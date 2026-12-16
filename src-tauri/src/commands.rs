//! Thin Tauri command wrappers around the pure modules.

use crate::models::{
    AgentStatus, AppConfig, AppError, AppResult, FileData, SessionInfo, TerminalSize, TreeNode,
    Workspace, WriteResult,
};
use crate::pty::{Sessions, Spawn};
use crate::watcher::{self, WatchState};
use crate::{agent_env, config, fsops, plan, reorg, topic, tree, youtube};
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
    /// The last rename or applied plan, while it can still be taken back.
    pub last_change: Mutex<Option<reorg::Change>>,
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

    /// Another change to the files ends the chance to take back the last one.
    fn forget_change(&self) {
        self.last_change.lock().unwrap().take();
    }

    /// Keep a change for taking back; returns its id.
    fn remember(&self, change: Option<reorg::Change>) -> Option<String> {
        let id = change.as_ref().map(|c| c.id.to_string());
        *self.last_change.lock().unwrap() = change;
        id
    }

    fn plan_file(&self, workspace_id: &str) -> AppResult<PathBuf> {
        Ok(agent_env::plan_dir(&self.agent_dir(workspace_id)?).join(agent_env::PLAN_FILE))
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

/// A fixed folder of a learning topic (來源, 概念, 學習日誌, 藍圖) that was
/// deleted or renamed is made again when something is to be written in it.
fn restore_fixed_folder(state: &AppState, dir: &Path) {
    if dir.exists() {
        return;
    }
    let (Some(parent), Some(name)) = (dir.parent(), dir.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    if !topic::FOLDERS.contains(&name) {
        return;
    }
    let is_topic = state
        .config
        .lock()
        .unwrap()
        .workspaces
        .iter()
        .any(|w| w.topic.as_deref().is_some_and(|t| crate::relink::same_path(Path::new(t), parent)));
    if is_topic && parent.is_dir() {
        let _ = std::fs::create_dir(dir);
    }
}

/// Write a new, blank map for a learning topic whose map is gone (deleted or
/// renamed); the mode is chosen again. The topic's notes are not touched, and
/// fixed folders that are missing come back too. Returns the map's path.
#[tauri::command]
pub fn recreate_topic_map(
    state: State<AppState>,
    workspace_id: String,
    mode: String,
    created: String,
) -> AppResult<String> {
    topic::check_mode(&mode)?;
    let ws = state.workspace(&workspace_id)?;
    let dir = PathBuf::from(ws.topic.clone().ok_or_else(|| AppError::invalid("這個 workspace 不是學習主題"))?);
    if dir.join(topic::MAP_FILE).exists() {
        return Err(AppError::invalid("主題地圖已經存在"));
    }
    let info = topic::TopicInfo {
        name: ws.name.clone(),
        goal: String::new(),
        mode,
        target_date: String::new(),
        scope: String::new(),
        created,
    };
    Ok(text(&topic::scaffold(&dir, &info)?))
}

/// Create an empty document in a workspace folder; returns its path.
#[tauri::command]
pub fn create_file(state: State<AppState>, dir: String, name: String) -> AppResult<String> {
    state.forget_change();
    restore_fixed_folder(&state, Path::new(&dir));
    let path = fsops::create_file(Path::new(&dir), &name, &state.all_roots())?;
    Ok(path.to_string_lossy().to_string())
}

/// Create an empty folder in a workspace folder; returns its path.
#[tauri::command]
pub fn create_folder(state: State<AppState>, dir: String, name: String) -> AppResult<String> {
    state.forget_change();
    let path = fsops::create_folder(Path::new(&dir), &name, &state.all_roots())?;
    Ok(path.to_string_lossy().to_string())
}

/// What a rename or an applied plan did: what moved where (in order), which
/// documents had their links or concept names updated, and the id to take
/// it back with.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    /// For a rename: where the document or folder is now.
    pub path: String,
    pub moves: Vec<[String; 2]>,
    pub updated: Vec<reorg::Updated>,
    pub failed: Vec<String>,
    pub change_id: Option<String>,
}

fn text(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn scope_of(ws: &Workspace) -> reorg::Scope {
    reorg::Scope {
        roots: ws.folders.clone(),
        topic: ws.topic.as_ref().map(PathBuf::from),
    }
}

/// The workspace that holds `path`, where links to it can be (all workspace
/// folders, without a topic, if none holds it).
fn scope_holding(state: &AppState, path: &Path) -> reorg::Scope {
    let canon = fsops::canonical(path);
    let guard = state.config.lock().unwrap();
    let inside = |folder: &String| {
        let root = Path::new(folder).canonicalize().ok();
        matches!((&canon, root), (Some(p), Some(r)) if p.starts_with(&r))
    };
    match guard.workspaces.iter().find(|w| w.folders.iter().any(inside)) {
        Some(ws) => scope_of(ws),
        None => reorg::Scope {
            roots: guard.workspaces.iter().flat_map(|w| w.folders.clone()).collect(),
            topic: None,
        },
    }
}

/// Rename (or move) one document or folder as a change of one step.
fn rename_one(state: &AppState, from: PathBuf, to: PathBuf) -> AppResult<Changed> {
    let scope = scope_holding(state, &from);
    let applied = reorg::apply(&[reorg::Step::Move { from, to: to.clone(), rename: true }], &scope);
    if let Some((_, reason)) = applied.skipped.into_iter().next() {
        return Err(AppError::invalid(reason));
    }
    Ok(Changed {
        path: text(&to),
        moves: applied.moves.iter().map(|(a, b)| [text(a), text(b)]).collect(),
        updated: applied.updated,
        failed: applied.failed.iter().map(|p| text(p)).collect(),
        change_id: state.remember(applied.change),
    })
}

/// Rename a document within its folder, then update the links to it (and,
/// for a concept of a learning topic, the properties that name it).
#[tauri::command(async)]
pub fn rename_file(state: State<AppState>, path: String, name: String) -> AppResult<Changed> {
    state.check(&path)?;
    let from = PathBuf::from(&path);
    let old_name = from
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let new_name = fsops::renamed_file_name(old_name, &name)?;
    let to = from.with_file_name(&new_name);
    if new_name == old_name {
        return Ok(Changed { path: text(&to), ..Changed::default() });
    }
    if !from.is_file() {
        return Err(AppError::not_found("檔案不存在"));
    }
    rename_one(&state, from, to)
}

/// Rename a folder inside a workspace folder, then update the links to the
/// documents in it.
#[tauri::command(async)]
pub fn rename_folder(state: State<AppState>, path: String, name: String) -> AppResult<Changed> {
    let name = fsops::valid_name(&name)?.to_string();
    let from = PathBuf::from(&path);
    fsops::check_subfolder(&from, &state.all_roots())?;
    let to = from.with_file_name(&name);
    if from == to {
        return Ok(Changed { path: text(&to), ..Changed::default() });
    }
    rename_one(&state, from, to)
}

/// What taking the last change back did.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Undone {
    pub moves: Vec<[String; 2]>,
    pub updated: Vec<reorg::Updated>,
    pub failed: Vec<String>,
    pub problems: Vec<String>,
}

/// Take back the last rename or applied plan, if `id` is still the last one.
#[tauri::command(async)]
pub fn undo_change(state: State<AppState>, id: String) -> AppResult<Undone> {
    let change = {
        let mut last = state.last_change.lock().unwrap();
        if last.as_ref().map(|c| c.id.to_string()) != Some(id) {
            return Err(AppError::invalid("這個變更已經不能復原：之後又做了其他檔案操作"));
        }
        last.take().unwrap()
    };
    let undone = reorg::undo(&change);
    Ok(Undone {
        moves: undone.moves.iter().map(|(a, b)| [text(a), text(b)]).collect(),
        updated: undone.updated,
        failed: undone.failed.iter().map(|p| text(p)).collect(),
        problems: undone.problems,
    })
}

/// What deleting a folder would affect: its documents, its other files and
/// the documents outside it that link into it.
#[tauri::command(async)]
pub fn folder_report(state: State<AppState>, path: String) -> AppResult<reorg::FolderReport> {
    let dir = PathBuf::from(&path);
    fsops::check_subfolder(&dir, &state.all_roots())?;
    let scope = scope_holding(&state, &dir);
    Ok(reorg::folder_report(&dir, &scope.roots))
}

/// Something that changes whenever the agent hands in a new plan; None when
/// there is no plan waiting.
#[tauri::command]
pub fn plan_stamp(state: State<AppState>, workspace_id: String) -> AppResult<Option<String>> {
    Ok(plan::stamp(&state.plan_file(&workspace_id)?))
}

/// The plan waiting for the user, if any.
#[tauri::command(async)]
pub fn plan_read(state: State<AppState>, workspace_id: String) -> AppResult<Option<plan::Plan>> {
    let ws = state.workspace(&workspace_id)?;
    Ok(plan::read(&state.plan_file(&workspace_id)?, &scope_of(&ws)))
}

/// The steps of the plan that can be steps, with their index in the plan.
fn plan_steps(file: &Path) -> AppResult<Vec<(usize, reorg::Step)>> {
    plan::selected_steps(file, &[true; 4096]).map_err(AppError::invalid)
}

/// What applying the selected items would do, without doing it.
#[tauri::command(async)]
pub fn plan_preview(state: State<AppState>, workspace_id: String, selected: Vec<bool>) -> AppResult<reorg::Preview> {
    let ws = state.workspace(&workspace_id)?;
    let indexed = plan_steps(&state.plan_file(&workspace_id)?)?;
    let steps: Vec<reorg::Step> = indexed.iter().map(|(_, s)| s.clone()).collect();
    let chosen: Vec<bool> = indexed.iter().map(|(i, _)| selected.get(*i).copied().unwrap_or(false)).collect();
    let seen = reorg::preview(&steps, &chosen, &scope_of(&ws));
    // Back to the plan's own numbering.
    let mut problems = vec![None; selected.len().max(indexed.last().map_or(0, |(i, _)| i + 1))];
    for ((i, _), problem) in indexed.iter().zip(seen.problems) {
        problems[*i] = problem;
    }
    Ok(reorg::Preview {
        problems,
        updated: seen.updated,
        broken: seen.broken.into_iter().map(|(k, docs)| (indexed[k].0, docs)).collect(),
    })
}

/// What applying a plan did.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanApplied {
    pub done: Vec<usize>,
    /// Items that were not done, with why.
    pub skipped: Vec<(usize, String)>,
    pub deleted: Vec<String>,
    #[serde(flatten)]
    pub changed: Changed,
}

/// Apply the selected items of the plan the user looked at (`stamp`), then
/// put the plan away.
#[tauri::command(async)]
pub fn plan_apply(
    state: State<AppState>,
    workspace_id: String,
    stamp: String,
    selected: Vec<bool>,
) -> AppResult<PlanApplied> {
    let ws = state.workspace(&workspace_id)?;
    let file = state.plan_file(&workspace_id)?;
    if plan::stamp(&file).as_deref() != Some(stamp.as_str()) {
        return Err(AppError::conflict("agent 在你檢視時更新了整理計畫，請看過新的計畫再套用"));
    }
    let indexed = plan::selected_steps(&file, &selected).map_err(AppError::invalid)?;
    let steps: Vec<reorg::Step> = indexed.iter().map(|(_, s)| s.clone()).collect();
    let applied = reorg::apply(&steps, &scope_of(&ws));
    let _ = std::fs::remove_file(&file);
    Ok(PlanApplied {
        done: applied.done.iter().map(|k| indexed[*k].0).collect(),
        skipped: applied.skipped.iter().map(|(k, why)| (indexed[*k].0, why.clone())).collect(),
        deleted: applied.deleted.iter().map(|p| text(p)).collect(),
        changed: Changed {
            path: String::new(),
            moves: applied.moves.iter().map(|(a, b)| [text(a), text(b)]).collect(),
            updated: applied.updated,
            failed: applied.failed.iter().map(|p| text(p)).collect(),
            change_id: state.remember(applied.change),
        },
    })
}

/// Put the plan away without applying it.
#[tauri::command]
pub fn plan_dismiss(state: State<AppState>, workspace_id: String) -> AppResult<()> {
    match std::fs::remove_file(state.plan_file(&workspace_id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(AppError::io(e)),
        _ => Ok(()),
    }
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
    restore_fixed_folder(&state, Path::new(&dir));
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
    state.forget_change();
    fsops::delete_folder(Path::new(&path), &state.all_roots())
}

/// Move a document to the recycle bin.
#[tauri::command]
pub fn delete_file(state: State<AppState>, path: String) -> AppResult<()> {
    state.check(&path)?;
    state.forget_change();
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
