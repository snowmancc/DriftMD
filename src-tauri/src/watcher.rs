//! Watches the active workspace's folders and tells the frontend what changed.

use crate::fsops::is_markdown;
use crate::tree::is_ignored_dir;
use notify::event::{EventKind, ModifyKind};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const DEBOUNCE: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct WatchState(pub Mutex<Option<RecommendedWatcher>>);

#[derive(Serialize, Clone)]
struct FileChanged {
    path: String,
}

/// What a batch of file-system events means for the UI.
#[derive(Default, Debug, PartialEq)]
pub struct Changes {
    pub tree: bool,
    pub files: HashSet<PathBuf>,
}

fn in_ignored_dir(path: &Path) -> bool {
    path.components().any(|c| {
        c.as_os_str()
            .to_str()
            .map(|s| s != "." && s != ".." && is_ignored_dir(s))
            .unwrap_or(false)
    })
}

pub fn classify(event: &Event, changes: &mut Changes) {
    let structural = matches!(
        event.kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    let content = matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_));
    for path in &event.paths {
        if in_ignored_dir(path) {
            continue;
        }
        let md = is_markdown(path);
        // A path without an extension is most likely a directory that was
        // created, removed or renamed (a removed path can no longer be asked).
        if structural && (md || path.extension().is_none()) {
            changes.tree = true;
        }
        if content && md {
            changes.files.insert(path.clone());
        }
    }
}

/// Replace the current watcher with one that watches `folders`.
pub fn rewatch(app: &AppHandle, state: &WatchState, folders: &[String]) {
    let mut guard = state.0.lock().unwrap();
    *guard = None; // dropping the old watcher ends its thread

    if folders.is_empty() {
        return;
    }
    let (tx, rx) = mpsc::channel::<Event>();
    let Ok(mut watcher) = notify::recommended_watcher(move |res: notify::Result<Event>| {
        if let Ok(event) = res {
            let _ = tx.send(event);
        }
    }) else {
        return;
    };
    for folder in folders {
        let _ = watcher.watch(Path::new(folder), RecursiveMode::Recursive);
    }
    *guard = Some(watcher);

    let app = app.clone();
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut changes = Changes::default();
            classify(&first, &mut changes);
            while let Ok(next) = rx.recv_timeout(DEBOUNCE) {
                classify(&next, &mut changes);
            }
            if changes.tree {
                let _ = app.emit("tree-changed", ());
            }
            for path in changes.files {
                let _ = app.emit(
                    "file-changed",
                    FileChanged {
                        path: path.to_string_lossy().to_string(),
                    },
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, DataChange, RemoveKind};

    fn ev(kind: EventKind, path: &str) -> Event {
        Event::new(kind).add_path(PathBuf::from(path))
    }

    #[test]
    fn classifies_events() {
        let mut c = Changes::default();
        classify(&ev(EventKind::Modify(ModifyKind::Data(DataChange::Any)), "r/a.md"), &mut c);
        assert!(!c.tree);
        assert!(c.files.contains(&PathBuf::from("r/a.md")));

        let mut c = Changes::default();
        classify(&ev(EventKind::Create(CreateKind::Any), "r/new.md"), &mut c);
        assert!(c.tree);

        let mut c = Changes::default();
        classify(&ev(EventKind::Remove(RemoveKind::Any), "r/folder"), &mut c);
        assert!(c.tree);
        assert!(c.files.is_empty());

        let mut c = Changes::default();
        classify(&ev(EventKind::Create(CreateKind::Any), "r/pic.png"), &mut c);
        classify(&ev(EventKind::Create(CreateKind::Any), "r/.git/x.md"), &mut c);
        classify(&ev(EventKind::Create(CreateKind::Any), "r/node_modules/p/readme.md"), &mut c);
        classify(&ev(EventKind::Create(CreateKind::Any), "r/.a.md.driftmd-tmp"), &mut c);
        assert_eq!(c, Changes::default());
    }
}
