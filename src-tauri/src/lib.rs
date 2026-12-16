mod agent_env;
mod commands;
mod config;
mod fsops;
mod http;
mod models;
mod pty;
mod plan;
mod relink;
mod reorg;
mod topic;
mod tree;
mod watcher;
mod youtube;

use commands::AppState;
use serde::Serialize;
use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;
use tauri::{Emitter, Manager};
use watcher::WatchState;

#[derive(Serialize, Clone)]
struct OpenFile {
    path: String,
}

/// The window is gone, and everything was saved before it closed. Normal
/// shutdown follows, but it has been seen to stall and leave a windowless
/// process behind that blocks the next launch; end the process if it does.
fn exit_soon() {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(3));
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
            TerminateProcess(GetCurrentProcess(), 0);
        }
        std::process::exit(0);
    });
}

/// The application's identifier before it was renamed to DriftMD.
const LEGACY_IDENTIFIER: &str = "dev.mdspace.editor";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Portable: a data folder beside the program holds everything DriftMD
    // keeps, including the web view's own profile, so nothing is left in the
    // user's profile on the computer it runs on.
    let portable = std::env::current_exe()
        .ok()
        .and_then(|exe| config::portable_dir(&exe));
    if let Some(dir) = &portable {
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            // SAFETY: nothing else is running yet; this is the first thing
            // the program does, before any thread is started.
            unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dir.join("webview")) };
        }
    }
    tauri::Builder::default()
        // Must be the first plugin: a second launch hands its arguments to the
        // running instance and exits.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            if let Some(file) = commands::find_markdown_arg(&argv, Path::new(&cwd)) {
                app.state::<AppState>().allow_file(&file);
                if let Some(dir) = file.parent() {
                    commands::allow_assets(app, dir);
                }
                let _ = app.emit(
                    "open-file",
                    OpenFile {
                        path: file.to_string_lossy().to_string(),
                    },
                );
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.state::<pty::Sessions>().kill_all();
                exit_soon();
            }
        })
        .setup(move |app| {
            // DRIFTMD_CONFIG_DIR keeps settings somewhere else, e.g. for tests.
            let config_dir = match config::settings_dir(
                std::env::var_os("DRIFTMD_CONFIG_DIR"),
                portable.clone(),
                || None,
            ) {
                Some(dir) => dir,
                None => {
                    let dir = app.path().app_config_dir()?;
                    // Settings from when the program was called md-space.
                    if let Some(parent) = dir.parent() {
                        config::adopt_legacy_settings(&dir, &parent.join(LEGACY_IDENTIFIER));
                    }
                    dir
                }
            };
            let config_path = config_dir.join("workspaces.json");
            let state = AppState {
                config: Mutex::new(config::load(&config_path)),
                config_path,
                extra_files: Mutex::new(HashSet::new()),
                startup_file: Mutex::new(None),
                last_change: Mutex::new(None),
            };

            let args: Vec<String> = std::env::args().collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            if let Some(file) = commands::find_markdown_arg(&args, &cwd) {
                state.allow_file(&file);
                if let Some(dir) = file.parent() {
                    commands::allow_assets(app.handle(), dir);
                }
                *state.startup_file.lock().unwrap() = Some(file.to_string_lossy().to_string());
            }

            let roots: Vec<String> = {
                let cfg = state.config.lock().unwrap();
                cfg.workspaces.iter().flat_map(|w| w.folders.clone()).collect()
            };
            for root in &roots {
                commands::allow_assets(app.handle(), Path::new(root));
            }

            let watch = WatchState::default();
            commands::refresh_watch(app.handle(), &state, &watch);
            app.manage(state);
            app.manage(watch);
            app.manage(pty::Sessions::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::create_workspace,
            commands::rename_workspace,
            commands::delete_workspace,
            commands::set_active_workspace,
            commands::add_folder,
            commands::remove_folder,
            commands::save_ui_state,
            commands::set_sidebar_collapsed,
            commands::set_theme,
            commands::set_content_width,
            commands::set_split_ratio,
            commands::reveal_path,
            commands::open_url,
            commands::scan_tree,
            commands::read_file,
            commands::write_file,
            commands::create_file,
            commands::create_folder,
            commands::rename_file,
            commands::delete_file,
            commands::rename_folder,
            commands::delete_folder,
            commands::undo_change,
            commands::recreate_topic_map,
            commands::folder_report,
            commands::plan_stamp,
            commands::plan_read,
            commands::plan_preview,
            commands::plan_apply,
            commands::plan_dismiss,
            commands::create_topic,
            commands::topic_changes,
            commands::youtube_existing,
            commands::youtube_prepare,
            commands::get_startup_file,
            commands::set_terminal_state,
            commands::agent_status,
            commands::agent_enable,
            commands::agent_reset,
            commands::agent_remove,
            commands::session_start,
            commands::session_write,
            commands::session_resize,
            commands::session_kill,
            commands::session_list,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
