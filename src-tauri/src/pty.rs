//! Terminal sessions for the small window: one pseudo-terminal per workspace.

use crate::models::{AppError, AppResult, SessionInfo};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Receives terminal output. Returns false once nobody is listening.
pub type Sink = Box<dyn Fn(&[u8]) -> bool + Send>;
pub type OnExit = Box<dyn FnOnce(String, Option<u32>) + Send>;

/// Output kept so a re-attached view can show what it missed.
const SCROLLBACK: usize = 512 * 1024;

/// Variables that identify a Claude Code session DriftMD itself was started
/// from (for example when it is launched from a terminal running Claude Code).
/// Passed on, they make the agent count as that session's child, and Claude
/// Code then refuses to continue its conversations. The user's own Claude Code
/// settings, such as `CLAUDE_CONFIG_DIR`, are kept.
const OUTER_SESSION_VARS: [&str; 13] = [
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_CHILD_NOTES_DIR",
    "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
    "CLAUDE_PID",
    "CLAUDE_EFFORT",
    "AI_AGENT",
];

#[derive(Default)]
struct Output {
    sink: Option<Sink>,
    scrollback: Vec<u8>,
}

struct Session {
    info: SessionInfo,
    writer: Box<dyn Write + Send>,
    master: Option<Box<dyn MasterPty + Send>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    output: Arc<Mutex<Output>>,
}

pub struct Spawn {
    pub workspace_id: String,
    pub kind: String,
    /// Whether the workspace's access limits are enforced on the program.
    pub restricted: bool,
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Default, Clone)]
pub struct Sessions {
    inner: Arc<Mutex<HashMap<String, Session>>>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(2),
        rows: rows.max(2),
        pixel_width: 0,
        pixel_height: 0,
    }
}

impl Sessions {
    pub fn list(&self) -> Vec<SessionInfo> {
        let map = self.inner.lock().unwrap();
        map.values().map(|s| s.info.clone()).collect()
    }

    pub fn running_for(&self, workspace_id: &str) -> Option<SessionInfo> {
        let map = self.inner.lock().unwrap();
        map.values()
            .find(|s| s.info.workspace_id == workspace_id && s.info.running)
            .map(|s| s.info.clone())
    }

    /// Point a running session at a new view and replay what it has shown.
    pub fn attach(&self, id: &str, sink: Sink, cols: u16, rows: u16) -> AppResult<SessionInfo> {
        let map = self.inner.lock().unwrap();
        let s = map
            .get(id)
            .ok_or_else(|| AppError::not_found("工作階段不存在"))?;
        {
            let mut out = s.output.lock().unwrap();
            if !out.scrollback.is_empty() {
                sink(&out.scrollback);
            }
            out.sink = Some(sink);
        }
        if let Some(master) = &s.master {
            let _ = master.resize(size(cols, rows));
        }
        Ok(s.info.clone())
    }

    pub fn start(&self, spec: Spawn, sink: Sink, on_exit: OnExit) -> AppResult<SessionInfo> {
        let pair = native_pty_system()
            .openpty(size(spec.cols, spec.rows))
            .map_err(AppError::io)?;

        // Batch files cannot be started directly; go through the shell.
        let lower = spec.program.to_lowercase();
        let mut cmd = if cfg!(windows) && (lower.ends_with(".cmd") || lower.ends_with(".bat")) {
            let mut c = CommandBuilder::new("cmd.exe");
            c.arg("/c");
            c.arg(&spec.program);
            c
        } else {
            CommandBuilder::new(&spec.program)
        };
        cmd.args(&spec.args);
        cmd.cwd(&spec.cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        for name in OUTER_SESSION_VARS {
            cmd.env_remove(name);
        }

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| AppError::io(format!("無法啟動程式：{e}")))?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(AppError::io)?;
        let writer = pair.master.take_writer().map_err(AppError::io)?;
        let killer = child.clone_killer();
        let output = Arc::new(Mutex::new(Output {
            sink: Some(sink),
            scrollback: Vec::new(),
        }));

        let info = SessionInfo {
            id: uuid::Uuid::new_v4().to_string(),
            workspace_id: spec.workspace_id.clone(),
            restricted: spec.restricted,
            kind: spec.kind,
            cwd: spec.cwd.to_string_lossy().to_string(),
            running: true,
        };

        {
            let mut map = self.inner.lock().unwrap();
            // A finished session of this workspace makes room for the new one.
            map.retain(|_, s| s.info.workspace_id != info.workspace_id || s.info.running);
            map.insert(
                info.id.clone(),
                Session {
                    info: info.clone(),
                    writer,
                    master: Some(pair.master),
                    killer,
                    output: output.clone(),
                },
            );
        }

        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let mut out = output.lock().unwrap();
                        out.scrollback.extend_from_slice(&buf[..n]);
                        if out.scrollback.len() > SCROLLBACK {
                            let cut = out.scrollback.len() - SCROLLBACK;
                            out.scrollback.drain(..cut);
                        }
                        let alive = out.sink.as_ref().map(|s| s(&buf[..n])).unwrap_or(false);
                        if !alive {
                            out.sink = None;
                        }
                    }
                }
            }
        });

        let inner = self.inner.clone();
        let id = info.id.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            // Let the last output through before the terminal is torn down;
            // on Windows the reader only finishes once the master is closed.
            std::thread::sleep(std::time::Duration::from_millis(150));
            let master = {
                let mut map = inner.lock().unwrap();
                map.get_mut(&id).and_then(|s| {
                    s.info.running = false;
                    s.master.take()
                })
            };
            drop(master);
            on_exit(id, code);
        });

        Ok(info)
    }

    pub fn write(&self, id: &str, data: &[u8]) -> AppResult<()> {
        let mut map = self.inner.lock().unwrap();
        let s = map
            .get_mut(id)
            .ok_or_else(|| AppError::not_found("工作階段不存在"))?;
        if !s.info.running {
            return Ok(());
        }
        s.writer.write_all(data).map_err(AppError::io)?;
        s.writer.flush().map_err(AppError::io)
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
        let map = self.inner.lock().unwrap();
        if let Some(master) = map.get(id).and_then(|s| s.master.as_ref()) {
            master.resize(size(cols, rows)).map_err(AppError::io)?;
        }
        Ok(())
    }

    pub fn kill(&self, id: &str) {
        let mut map = self.inner.lock().unwrap();
        if let Some(s) = map.get_mut(id) {
            let _ = s.killer.kill();
        }
    }

    /// End and forget every session of a workspace.
    pub fn drop_workspace(&self, workspace_id: &str) {
        let mut map = self.inner.lock().unwrap();
        map.retain(|_, s| {
            if s.info.workspace_id == workspace_id {
                let _ = s.killer.kill();
                false
            } else {
                true
            }
        });
    }

    pub fn kill_all(&self) {
        let mut map = self.inner.lock().unwrap();
        for s in map.values_mut() {
            let _ = s.killer.kill();
            s.master.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    fn echo(workspace: &str, text: &str) -> Spawn {
        let (program, args) = if cfg!(windows) {
            ("cmd.exe", vec!["/c".to_string(), format!("echo {text}")])
        } else {
            ("sh", vec!["-c".to_string(), format!("echo {text}")])
        };
        Spawn {
            workspace_id: workspace.into(),
            kind: "shell".into(),
            restricted: false,
            program: program.into(),
            args,
            cwd: std::env::temp_dir(),
            cols: 80,
            rows: 24,
        }
    }

    fn waiting(workspace: &str) -> Spawn {
        let (program, args) = if cfg!(windows) {
            ("cmd.exe", vec![])
        } else {
            ("sh", vec![])
        };
        Spawn {
            workspace_id: workspace.into(),
            kind: "agent".into(),
            restricted: true,
            program: program.into(),
            args,
            cwd: std::env::temp_dir(),
            cols: 80,
            rows: 24,
        }
    }

    /// The Windows pseudo-terminal asks where the cursor is and waits for the
    /// answer before the program runs; a real terminal view replies by itself.
    fn answer_cursor_query(sessions: &Sessions, id: &str) {
        sessions.write(id, b"[1;1R").unwrap();
    }

    fn collector() -> (Sink, Arc<Mutex<Vec<u8>>>) {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let s = seen.clone();
        (
            Box::new(move |b: &[u8]| {
                s.lock().unwrap().extend_from_slice(b);
                true
            }),
            seen,
        )
    }

    #[test]
    fn output_arrives_and_exit_is_reported() {
        let sessions = Sessions::default();
        let (sink, seen) = collector();
        let (tx, rx) = mpsc::channel();
        let info = sessions
            .start(
                echo("w1", "hello-pty"),
                sink,
                Box::new(move |id, code| tx.send((id, code)).unwrap()),
            )
            .unwrap();
        assert!(info.running && !info.restricted);
        answer_cursor_query(&sessions, &info.id);

        let (id, code) = rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert_eq!(id, info.id);
        assert_eq!(code, Some(0));
        std::thread::sleep(Duration::from_millis(300));
        let text = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
        assert!(text.contains("hello-pty"), "{text}");
        assert!(sessions.running_for("w1").is_none());
        assert_eq!(sessions.list().len(), 1);
        assert!(!sessions.list()[0].running);
    }

    #[test]
    fn an_outer_claude_code_session_is_not_passed_on() {
        // SAFETY: no other test reads or writes these variables.
        unsafe {
            std::env::set_var("CLAUDE_CODE_SESSION_ID", "outer-session-id");
            std::env::set_var("CLAUDE_CODE_DRIFTMD_TEST_KEEP", "kept-setting");
        }
        let mut spec = echo("w-env", "x");
        spec.args = if cfg!(windows) {
            vec!["/c".into(), "echo [%CLAUDE_CODE_SESSION_ID%] [%CLAUDE_CODE_DRIFTMD_TEST_KEEP%]".into()]
        } else {
            vec!["-c".into(), "echo [${CLAUDE_CODE_SESSION_ID:-%CLAUDE_CODE_SESSION_ID%}] [$CLAUDE_CODE_DRIFTMD_TEST_KEEP]".into()]
        };
        let sessions = Sessions::default();
        let (sink, seen) = collector();
        let (tx, rx) = mpsc::channel();
        let info = sessions
            .start(spec, sink, Box::new(move |_, _| tx.send(()).unwrap()))
            .unwrap();
        answer_cursor_query(&sessions, &info.id);
        rx.recv_timeout(Duration::from_secs(20)).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let text = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
        assert!(text.contains("[%CLAUDE_CODE_SESSION_ID%] [kept-setting]"), "{text}");
        assert!(!text.contains("outer-session-id"), "{text}");
    }

    #[test]
    fn input_reaches_the_program_and_kill_ends_it() {
        let sessions = Sessions::default();
        let (sink, seen) = collector();
        let (tx, rx) = mpsc::channel();
        let info = sessions
            .start(waiting("w2"), sink, Box::new(move |_, _| tx.send(()).unwrap()))
            .unwrap();
        assert!(info.restricted);
        answer_cursor_query(&sessions, &info.id);
        assert_eq!(sessions.running_for("w2").unwrap().id, info.id);

        sessions.write(&info.id, b"echo typed-marker\r\n").unwrap();
        let mut found = false;
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(100));
            if String::from_utf8_lossy(&seen.lock().unwrap()).contains("typed-marker") {
                found = true;
                break;
            }
        }
        assert!(found);
        sessions.resize(&info.id, 100, 30).unwrap();

        // A second view gets what was shown so far.
        let (sink2, seen2) = collector();
        sessions.attach(&info.id, sink2, 90, 20).unwrap();
        assert!(String::from_utf8_lossy(&seen2.lock().unwrap()).contains("typed-marker"));

        sessions.kill(&info.id);
        rx.recv_timeout(Duration::from_secs(20)).unwrap();
        assert!(sessions.running_for("w2").is_none());
        sessions.drop_workspace("w2");
        assert!(sessions.list().is_empty());
    }
}
