//! Thin Tauri command wrappers around the pure modules.

use crate::models::{
    AgentStatus, AppConfig, AppError, AppResult, FileData, SessionInfo, TerminalSize, TreeNode,
    Workspace, WriteResult,
};
use crate::pty::{Sessions, Spawn};
use crate::watcher::{self, WatchState};
use crate::{agent_env, config, fsops, relink, topic, tree, youtube};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::Emitter;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub struct AppState {
    pub config: Mutex<AppConfig>,
    pub config_path: PathBuf,
    /// Files opened explicitly (file association / command line) this session.
    pub extra_files: Mutex<HashSet<PathBuf>>,
    pub startup_file: Mutex<Option<String>>,
}

impl AppState {
    /// Apply a change to a copy of the config, persist it, then commit it.
    /// If saving fails, the in-memory config is left as it was.
    fn mutate(&self, f: impl FnOnce(&mut AppConfig) -> AppResult<()>) -> AppResult<AppConfig> {
        let mut guard = self.config.lock().unwrap();
        let mut next = guard.clone();
        f(&mut next)?;
        config::save(&self.config_path, &next)?;
        *guard = next.clone();
        Ok(next)
    }

    fn all_roots(&self) -> Vec<String> {
        let guard = self.config.lock().unwrap();
        guard
            .workspaces
            .iter()
            .flat_map(|w| w.folders.iter().cloned())
            .collect()
    }

    fn check(&self, path: &str) -> AppResult<PathBuf> {
        let extra = self.extra_files.lock().unwrap();
        fsops::check_allowed(Path::new(path), &self.all_roots(), &extra)
    }

    fn workspace(&self, id: &str) -> AppResult<Workspace> {
        let guard = self.config.lock().unwrap();
        guard
            .workspaces
            .iter()
            .find(|w| w.id == id)
            .cloned()
            .ok_or_else(|| AppError::not_found("找不到 workspace"))
    }

    fn agent_dir(&self, id: &str) -> AppResult<PathBuf> {
        let base = self.config_path.parent().unwrap_or(Path::new("."));
        agent_env::env_dir(base, id)
    }

    pub fn allow_file(&self, path: &Path) {
        if let Some(canon) = fsops::canonical(path) {
            self.extra_files.lock().unwrap().insert(canon);
        }
    }
}

/// Let the webview load images that live inside `dir` (for relative image
/// links in documents). Nothing outside allowed folders is exposed.
pub fn allow_assets(app: &AppHandle, dir: &Path) {
    let _ = app.asset_protocol_scope().allow_directory(dir, true);
}

pub fn refresh_watch(app: &AppHandle, state: &AppState, watch: &WatchState) {
    let folders = {
        let cfg = state.config.lock().unwrap();
        cfg.active_workspace_id
            .as_ref()
            .and_then(|id| cfg.workspaces.iter().find(|w| &w.id == id))
            .map(|w| w.folders.clone())
            .unwrap_or_default()
    };
    watcher::rewatch(app, watch, &folders);
}

#[tauri::command]
pub fn get_config(state: State<AppState>) -> AppConfig {
    state.config.lock().unwrap().clone()
}

#[tauri::command]
pub fn create_workspace(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    name: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::create_workspace(c, &name).map(|_| ()))?;
    refresh_watch(&app, &state, &watch);
    Ok(cfg)
}

#[tauri::command]
pub fn rename_workspace(
    app: AppHandle,
    state: State<AppState>,
    id: String,
    name: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::rename_workspace(c, &id, &name))?;
    sync_agent_env(&app, &state, &id);
    Ok(cfg)
}

#[tauri::command]
pub fn delete_workspace(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    sessions: State<Sessions>,
    id: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::delete_workspace(c, &id))?;
    sessions.drop_workspace(&id);
    if let Ok(dir) = state.agent_dir(&id) {
        let _ = agent_env::remove(&dir);
    }
    refresh_watch(&app, &state, &watch);
    Ok(cfg)
}

#[tauri::command]
pub fn set_active_workspace(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    id: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::set_active(c, &id))?;
    refresh_watch(&app, &state, &watch);
    Ok(cfg)
}

#[tauri::command]
pub fn add_folder(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    id: String,
    path: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::add_folder(c, &id, &path))?;
    allow_assets(&app, Path::new(&path));
    refresh_watch(&app, &state, &watch);
    sync_agent_env(&app, &state, &id);
    Ok(cfg)
}

#[tauri::command]
pub fn remove_folder(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    id: String,
    path: String,
) -> AppResult<AppConfig> {
    let cfg = state.mutate(|c| config::remove_folder(c, &id, &path))?;
    refresh_watch(&app, &state, &watch);
    sync_agent_env(&app, &state, &id);
    Ok(cfg)
}

#[tauri::command]
pub fn save_ui_state(
    state: State<AppState>,
    id: String,
    last_opened_file: Option<String>,
    open_files: Vec<String>,
    expanded: Vec<String>,
    right_files: Option<Vec<String>>,
    beside_file: Option<String>,
    active_side: Option<String>,
) -> AppResult<()> {
    state
        .mutate(|c| {
            config::save_ui_state(
                c,
                &id,
                last_opened_file,
                open_files,
                expanded,
                right_files.unwrap_or_default(),
                beside_file,
                active_side.as_deref().unwrap_or(""),
            )
        })
        .map(|_| ())
}

#[tauri::command]
pub fn set_sidebar_collapsed(state: State<AppState>, collapsed: bool) -> AppResult<()> {
    state
        .mutate(|c| {
            c.sidebar_collapsed = collapsed;
            Ok(())
        })
        .map(|_| ())
}

#[tauri::command]
pub fn set_theme(state: State<AppState>, theme: String) -> AppResult<()> {
    state.mutate(|c| config::set_theme(c, &theme)).map(|_| ())
}

/// Hand a web address to the system's browser. DriftMD itself fetches
/// nothing; only http and https addresses are passed on.
#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    if !is_web_url(&url) {
        return Err(AppError::invalid("只能開啟 http 或 https 的網址"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(AppError::io)
}

/// Show a workspace folder, or a file in one, in the system's file manager:
/// a folder is opened, a file is selected in the folder that holds it.
#[tauri::command]
pub fn reveal_path(app: AppHandle, state: State<AppState>, path: String) -> AppResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let canon = fsops::check_inside(Path::new(&path), &state.all_roots())?;
    // The file manager does not take the long-path form canonicalize returns.
    let text = canon.to_string_lossy();
    let plain = text.strip_prefix(r"\\?\").unwrap_or(&text).to_string();
    if canon.is_dir() {
        app.opener().open_path(plain, None::<&str>).map_err(AppError::io)
    } else {
        app.opener().reveal_item_in_dir(plain).map_err(AppError::io)
    }
}

pub fn is_web_url(url: &str) -> bool {
    let lower = url.trim_start().to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://"))
        && !url.chars().any(|c| c.is_control())
}

#[tauri::command]
pub fn set_split_ratio(state: State<AppState>, ratio: f64) -> AppResult<()> {
    state
        .mutate(|c| config::set_split_ratio(c, ratio))
        .map(|_| ())
}

#[tauri::command]
pub fn set_content_width(state: State<AppState>, width: String) -> AppResult<()> {
    state
        .mutate(|c| config::set_content_width(c, &width))
        .map(|_| ())
}

#[tauri::command]
pub async fn scan_tree(state: State<'_, AppState>, id: String) -> AppResult<Vec<TreeNode>> {
    let folders = {
        let cfg = state.config.lock().unwrap();
        cfg.workspaces
            .iter()
            .find(|w| w.id == id)
            .map(|w| w.folders.clone())
            .ok_or_else(|| AppError::not_found("找不到 workspace"))?
    };
    tauri::async_runtime::spawn_blocking(move || {
        folders.iter().map(|f| tree::scan_root(f)).collect()
    })
    .await
    .map_err(AppError::io)
}

#[tauri::command]
pub fn read_file(state: State<AppState>, path: String) -> AppResult<FileData> {
    let canon = state.check(&path)?;
    fsops::read_file(&canon)
}

#[tauri::command]
pub fn write_file(
    state: State<AppState>,
    path: String,
    content: String,
    expected_mtime: Option<u64>,
) -> AppResult<WriteResult> {
    let canon = state.check(&path)?;
    fsops::write_file(&canon, &content, expected_mtime)
}

/// Create an empty document in a workspace folder; returns its path.
#[tauri::command]
pub fn create_file(state: State<AppState>, dir: String, name: String) -> AppResult<String> {
    let path = fsops::create_file(Path::new(&dir), &name, &state.all_roots())?;
    Ok(path.to_string_lossy().to_string())
}

/// Create an empty folder in a workspace folder; returns its path.
#[tauri::command]
pub fn create_folder(state: State<AppState>, dir: String, name: String) -> AppResult<String> {
    let path = fsops::create_folder(Path::new(&dir), &name, &state.all_roots())?;
    Ok(path.to_string_lossy().to_string())
}

/// What a rename did: where the document or folder is now, and which
/// documents had their links to it updated.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Renamed {
    pub path: String,
    pub updated: Vec<String>,
    pub failed: Vec<String>,
}

/// The folders of the workspace that holds `path` (all workspace folders if
/// none holds it), where links to it can be.
fn roots_holding(state: &AppState, path: &Path) -> Vec<String> {
    let canon = fsops::canonical(path);
    let guard = state.config.lock().unwrap();
    let inside = |folder: &String| {
        let root = Path::new(folder).canonicalize().ok();
        matches!((&canon, root), (Some(p), Some(r)) if p.starts_with(&r))
    };
    guard
        .workspaces
        .iter()
        .find(|w| w.folders.iter().any(inside))
        .map(|w| w.folders.clone())
        .unwrap_or_else(|| guard.workspaces.iter().flat_map(|w| w.folders.clone()).collect())
}

fn relinked(target: PathBuf, from: &Path, roots: &[String]) -> Renamed {
    let result = if target == from {
        relink::Relinked::default()
    } else {
        relink::relink_all(roots, from, &target)
    };
    let text = |paths: Vec<PathBuf>| paths.iter().map(|p| p.to_string_lossy().to_string()).collect();
    Renamed {
        path: target.to_string_lossy().to_string(),
        updated: text(result.updated),
        failed: text(result.failed),
    }
}

/// Rename a document within its folder, then update the links to it.
#[tauri::command(async)]
pub fn rename_file(state: State<AppState>, path: String, name: String) -> AppResult<Renamed> {
    state.check(&path)?;
    let from = PathBuf::from(&path);
    let roots = roots_holding(&state, &from);
    let target = fsops::rename_file(&from, &name)?;
    Ok(relinked(target, &from, &roots))
}

/// Rename a folder inside a workspace folder, then update the links to the
/// documents in it.
#[tauri::command(async)]
pub fn rename_folder(state: State<AppState>, path: String, name: String) -> AppResult<Renamed> {
    let from = PathBuf::from(&path);
    let roots = roots_holding(&state, &from);
    let target = fsops::rename_folder(&from, &name, &state.all_roots())?;
    Ok(relinked(target, &from, &roots))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicCreated {
    pub config: AppConfig,
    /// The topic's map, to open first.
    pub map: String,
}

/// Create a learning topic: a workspace with one topic folder that gets the
/// topic layout. The folder is a new one named after the topic in `parent`,
/// or the existing `folder`, which only gets what it is missing.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
pub fn create_topic(
    app: AppHandle,
    state: State<AppState>,
    watch: State<WatchState>,
    name: String,
    parent: Option<String>,
    folder: Option<String>,
    goal: String,
    mode: String,
    target_date: String,
    scope: String,
    created: String,
) -> AppResult<TopicCreated> {
    topic::check_mode(&mode)?;
    if name.trim().is_empty() {
        return Err(AppError::invalid("請輸入主題名稱"));
    }
    if goal.trim().is_empty() {
        return Err(AppError::invalid("請用一句話寫下學習目標"));
    }
    let dir = match (parent, folder) {
        (Some(parent), _) => topic::new_folder(Path::new(&parent), &name)?,
        (None, Some(folder)) if Path::new(&folder).is_dir() => PathBuf::from(folder),
        (None, Some(_)) => return Err(AppError::not_found("找不到選擇的資料夾")),
        (None, None) => return Err(AppError::invalid("請選擇主題資料夾的位置")),
    };
    let info = topic::TopicInfo {
        name: name.trim().to_string(),
        goal: goal.trim().to_string(),
        mode,
        target_date,
        scope,
        created,
    };
    let map = topic::scaffold(&dir, &info)?;
    let dir_text = dir.to_string_lossy().to_string();
    let cfg = state.mutate(|c| {
        let id = config::create_workspace(c, &info.name)?;
        config::add_folder(c, &id, &dir_text)?;
        if let Some(ws) = c.workspaces.iter_mut().find(|w| w.id == id) {
            ws.topic = ws.folders.first().cloned();
        }
        Ok(())
    })?;
    allow_assets(&app, &dir);
    refresh_watch(&app, &state, &watch);
    Ok(TopicCreated {
        config: cfg,
        map: map.to_string_lossy().to_string(),
    })
}

/// When the notes and the journal of a topic folder last changed.
#[tauri::command(async)]
pub fn topic_changes(state: State<AppState>, folder: String) -> AppResult<topic::Changes> {
    let dir = fsops::check_inside(Path::new(&folder), &state.all_roots())?;
    Ok(topic::changes(&dir))
}

/// Notes of the workspace already made from the video at `url`, and the
/// video's id. A playlist or an address that is not a video is refused here.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCheck {
    pub id: String,
    pub existing: Vec<String>,
}

#[tauri::command(async)]
pub fn youtube_existing(state: State<AppState>, workspace_id: String, url: String) -> AppResult<VideoCheck> {
    let id = youtube::video_id(&url).map_err(|p| AppError::invalid(p.message()))?;
    let ws = state.workspace(&workspace_id)?;
    Ok(VideoCheck {
        existing: youtube::notes_for(&id, &ws.folders),
        id,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoNote {
    pub video: youtube::Video,
    /// The note written in the folder, or None when the video cannot be used.
    pub note: Option<String>,
}

/// Read the video at `url` from YouTube; when it can be used, write its note
/// (properties, headings for the agent, the full transcript) in `dir`.
#[tauri::command(async)]
pub fn youtube_prepare(state: State<AppState>, url: String, dir: String, today: String) -> AppResult<VideoNote> {
    let id = youtube::video_id(&url).map_err(|p| AppError::invalid(p.message()))?;
    let dir = fsops::check_inside(Path::new(&dir), &state.all_roots())?;
    if !dir.is_dir() {
        return Err(AppError::invalid("請選擇要放筆記的資料夾"));
    }
    let video = youtube::fetch(&id).map_err(|e| AppError::new("io", e))?;
    if video.problem.is_some() {
        return Ok(VideoNote { video, note: None });
    }
    let path = youtube::free_note_path(&dir, &video.title);
    let text = youtube::note_text(&video, &today);
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut file) => {
            use std::io::Write;
            file.write_all(text.as_bytes()).map_err(AppError::io)?;
        }
        Err(e) => return Err(AppError::io(e)),
    }
    Ok(VideoNote {
        video,
        note: Some(path.to_string_lossy().to_string()),
    })
}

/// Move a folder inside a workspace folder to the recycle bin.
#[tauri::command(async)]
pub fn delete_folder(state: State<AppState>, path: String) -> AppResult<()> {
    fsops::delete_folder(Path::new(&path), &state.all_roots())
}

/// Move a document to the recycle bin.
#[tauri::command]
pub fn delete_file(state: State<AppState>, path: String) -> AppResult<()> {
    state.check(&path)?;
    fsops::delete_file(Path::new(&path))
}

#[tauri::command]
pub fn get_startup_file(state: State<AppState>) -> Option<String> {
    state.startup_file.lock().unwrap().take()
}

/// First argument that names an existing Markdown file, as an absolute path.
pub fn find_markdown_arg(args: &[String], cwd: &Path) -> Option<PathBuf> {
    args.iter().skip(1).find_map(|arg| {
        let p = Path::new(arg);
        let abs = if p.is_absolute() {
            p.to_path_buf()
        } else {
            cwd.join(p)
        };
        (fsops::is_markdown(&abs) && abs.is_file()).then_some(abs)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_markdown_argument() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), "").unwrap();
        std::fs::write(dir.path().join("b.txt"), "").unwrap();
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();

        let abs = dir.path().join("a.md");
        assert_eq!(
            find_markdown_arg(&args(&["app.exe", "--flag", &abs.to_string_lossy()]), dir.path()),
            Some(abs.clone())
        );
        assert_eq!(find_markdown_arg(&args(&["app.exe", "a.md"]), dir.path()), Some(abs));
        assert_eq!(find_markdown_arg(&args(&["app.exe", "b.txt"]), dir.path()), None);
        assert_eq!(find_markdown_arg(&args(&["app.exe", "missing.md"]), dir.path()), None);
        // the executable itself is never treated as the file
        assert_eq!(find_markdown_arg(&args(&["a.md"]), dir.path()), None);
    }
}

// ---- Agent environment and terminal sessions ----

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct EnvChanged {
    workspace_id: String,
}

#[derive(Serialize, Clone)]
struct SessionExit {
    id: String,
    code: Option<u32>,
}

/// After the workspace's folders or name change, bring an enabled agent
/// environment in line and tell the window.
fn sync_agent_env(app: &AppHandle, state: &AppState, id: &str) {
    let (Ok(ws), Ok(dir)) = (state.workspace(id), state.agent_dir(id)) else {
        return;
    };
    let Some(setup) = agent_env::read_setup(&dir) else {
        return;
    };
    if agent_env::sync(&dir, &ws, &setup).is_ok() {
        let _ = app.emit(
            "agent-env-changed",
            EnvChanged {
                workspace_id: id.to_string(),
            },
        );
    }
}

#[tauri::command]
pub fn set_terminal_state(
    state: State<AppState>,
    open: bool,
    size: Option<TerminalSize>,
) -> AppResult<()> {
    state
        .mutate(|c| {
            c.terminal_open = open;
            if size.is_some() {
                c.terminal_size = size;
            }
            Ok(())
        })
        .map(|_| ())
}

#[tauri::command(async)]
pub fn agent_status(state: State<AppState>, workspace_id: String) -> AppResult<AgentStatus> {
    let ws = state.workspace(&workspace_id)?;
    Ok(agent_env::status(&state.agent_dir(&workspace_id)?, &ws))
}

fn require_agent() -> AppResult<agent_env::AgentProgram> {
    let agent = agent_env::find_agent().ok_or_else(|| {
        AppError::not_found("找不到 Claude Code。請先安裝並登入後再啟用 agent。")
    })?;
    agent_env::check_version(&agent)?;
    Ok(agent)
}

/// Create the environment, or bring it up to date. `mode` and `command`
/// change what it is set up for; left out, an existing setup is kept and a
/// new environment is for Claude Code.
#[tauri::command(async)]
pub fn agent_enable(
    state: State<AppState>,
    workspace_id: String,
    mode: Option<String>,
    command: Option<String>,
) -> AppResult<AgentStatus> {
    let ws = state.workspace(&workspace_id)?;
    let dir = state.agent_dir(&workspace_id)?;
    let mut setup = agent_env::read_setup(&dir).unwrap_or_else(agent_env::Setup::claude);
    if let Some(mode) = mode {
        setup.mode = agent_env::Mode::parse(&mode)
            .ok_or_else(|| AppError::invalid("未知的 agent 類型"))?;
    }
    if let Some(command) = command {
        setup.command = agent_env::check_command(&command)?;
    }
    if setup.mode == agent_env::Mode::Claude {
        setup.command.clear();
        // Nothing is created unless the agent can actually be started.
        require_agent()?;
    }
    agent_env::sync(&dir, &ws, &setup)?;
    Ok(agent_env::status(&dir, &ws))
}

#[tauri::command(async)]
pub fn agent_reset(
    state: State<AppState>,
    sessions: State<Sessions>,
    workspace_id: String,
) -> AppResult<AgentStatus> {
    let ws = state.workspace(&workspace_id)?;
    let dir = state.agent_dir(&workspace_id)?;
    // The rebuilt environment is for the same agent as before.
    let setup = agent_env::read_setup(&dir).unwrap_or_else(agent_env::Setup::claude);
    if setup.mode == agent_env::Mode::Claude {
        require_agent()?;
    }
    sessions.drop_workspace(&workspace_id);
    agent_env::remove(&dir)?;
    agent_env::sync(&dir, &ws, &setup)?;
    Ok(agent_env::status(&dir, &ws))
}

#[tauri::command(async)]
pub fn agent_remove(
    state: State<AppState>,
    sessions: State<Sessions>,
    workspace_id: String,
) -> AppResult<()> {
    sessions.drop_workspace(&workspace_id);
    agent_env::remove(&state.agent_dir(&workspace_id)?)
}

fn shell_program() -> String {
    if cfg!(windows) {
        "powershell.exe".to_string()
    } else {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string())
    }
}

fn home_dir() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(async)]
pub fn session_start(
    app: AppHandle,
    state: State<AppState>,
    sessions: State<Sessions>,
    workspace_id: String,
    kind: String,
    cwd: Option<String>,
    resume: Option<bool>,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
) -> AppResult<SessionInfo> {
    let ws = state.workspace(&workspace_id)?;
    let sink: crate::pty::Sink =
        Box::new(move |bytes| on_output.send(InvokeResponseBody::Raw(bytes.to_vec())).is_ok());

    // One session per workspace: an existing one is shown again, not doubled.
    if let Some(existing) = sessions.running_for(&workspace_id) {
        return sessions.attach(&existing.id, sink, cols, rows);
    }

    let env_dir = state.agent_dir(&workspace_id)?;
    let mut restricted = false;
    let (program, args, dir) = match kind.as_str() {
        "agent" => {
            let setup = agent_env::read_setup(&env_dir).unwrap_or_else(agent_env::Setup::claude);
            match setup.mode {
                agent_env::Mode::Claude => {
                    let agent = require_agent()?;
                    // Regenerated on every start so the limits are never stale.
                    agent_env::sync(&env_dir, &ws, &setup)?;
                    // Continuing is only possible when there is something to continue.
                    let resume = resume
                        .unwrap_or(false)
                        .then(|| agent_env::latest_conversation(&agent_env::history_root(), &env_dir))
                        .flatten();
                    let args = agent_env::launch_args(&agent, &env_dir, resume.as_deref());
                    restricted = true;
                    (agent.program, args, env_dir)
                }
                agent_env::Mode::Generic => {
                    agent_env::sync(&env_dir, &ws, &setup)?;
                    // Without a command the user starts the agent by hand.
                    let (program, args) = agent_env::generic_launch(&setup.command)
                        .unwrap_or_else(|| (shell_program(), Vec::new()));
                    (program, args, env_dir)
                }
            }
        }
        "shell" => {
            let dir = if env_dir.is_dir() { env_dir } else { home_dir() };
            (shell_program(), Vec::new(), dir)
        }
        "custom" => {
            let dir = PathBuf::from(cwd.unwrap_or_default());
            if !dir.is_dir() {
                return Err(AppError::not_found("找不到指定的目錄"));
            }
            (shell_program(), Vec::new(), dir)
        }
        _ => return Err(AppError::invalid("未知的開啟方式")),
    };

    let handle = app.clone();
    sessions.start(
        Spawn {
            workspace_id,
            kind,
            restricted,
            program,
            args,
            cwd: dir,
            cols,
            rows,
        },
        sink,
        Box::new(move |id, code| {
            let _ = handle.emit("session-exit", SessionExit { id, code });
        }),
    )
}

#[tauri::command]
pub fn session_write(sessions: State<Sessions>, id: String, data: String) -> AppResult<()> {
    sessions.write(&id, data.as_bytes())
}

#[tauri::command]
pub fn session_resize(sessions: State<Sessions>, id: String, cols: u16, rows: u16) -> AppResult<()> {
    sessions.resize(&id, cols, rows)
}

#[tauri::command]
pub fn session_kill(sessions: State<Sessions>, id: String) {
    sessions.kill(&id);
}

#[tauri::command]
pub fn session_list(sessions: State<Sessions>) -> Vec<SessionInfo> {
    sessions.list()
}

#[cfg(test)]
mod url_tests {
    use super::is_web_url;

    #[test]
    fn only_web_addresses_are_handed_to_the_system() {
        assert!(is_web_url("https://example.com/a?b#c"));
        assert!(is_web_url("HTTP://example.com"));
        for bad in ["file:///C:/x", "C:/Windows/notepad.exe", "javascript:alert(1)", "mailto:a@b.c", "", "https://a
b"] {
            assert!(!is_web_url(bad), "{bad}");
        }
    }
}
