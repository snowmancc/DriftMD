//! Workspace settings: pure operations on `AppConfig` plus atomic load/save.

use crate::fsops::atomic_write;
use crate::models::{AppConfig, AppError, AppResult, Workspace};
use std::path::Path;

pub fn load(path: &Path) -> AppConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(path: &Path, config: &AppConfig) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(AppError::io)?;
    }
    let json = serde_json::to_string_pretty(config).map_err(AppError::io)?;
    atomic_write(path, json.as_bytes())
}

/// Key used to decide whether two folder paths are the same folder.
fn folder_key(path: &str) -> String {
    let trimmed = path.trim().trim_end_matches(['/', '\\']).replace('/', "\\");
    if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed
    }
}

fn clean_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("Workspace 名稱不可為空"));
    }
    Ok(name.to_string())
}

fn find<'a>(config: &'a mut AppConfig, id: &str) -> AppResult<&'a mut Workspace> {
    config
        .workspaces
        .iter_mut()
        .find(|w| w.id == id)
        .ok_or_else(|| AppError::not_found("找不到 workspace"))
}

pub fn create_workspace(config: &mut AppConfig, name: &str) -> AppResult<String> {
    let name = clean_name(name)?;
    let id = uuid::Uuid::new_v4().to_string();
    config.workspaces.push(Workspace {
        id: id.clone(),
        name,
        ..Default::default()
    });
    config.active_workspace_id = Some(id.clone());
    Ok(id)
}

pub fn rename_workspace(config: &mut AppConfig, id: &str, name: &str) -> AppResult<()> {
    let name = clean_name(name)?;
    find(config, id)?.name = name;
    Ok(())
}

pub fn delete_workspace(config: &mut AppConfig, id: &str) -> AppResult<()> {
    let before = config.workspaces.len();
    config.workspaces.retain(|w| w.id != id);
    if config.workspaces.len() == before {
        return Err(AppError::not_found("找不到 workspace"));
    }
    if config.active_workspace_id.as_deref() == Some(id) {
        config.active_workspace_id = config.workspaces.first().map(|w| w.id.clone());
    }
    Ok(())
}

pub fn set_active(config: &mut AppConfig, id: &str) -> AppResult<()> {
    find(config, id)?;
    config.active_workspace_id = Some(id.to_string());
    Ok(())
}

pub fn add_folder(config: &mut AppConfig, id: &str, path: &str) -> AppResult<()> {
    if !Path::new(path).is_dir() {
        return Err(AppError::invalid("路徑不是資料夾"));
    }
    let ws = find(config, id)?;
    let key = folder_key(path);
    if ws.folders.iter().any(|f| folder_key(f) == key) {
        return Err(AppError::invalid("此資料夾已在 workspace 中"));
    }
    ws.folders
        .push(path.trim().trim_end_matches(['/', '\\']).to_string());
    Ok(())
}

pub fn remove_folder(config: &mut AppConfig, id: &str, path: &str) -> AppResult<()> {
    let ws = find(config, id)?;
    let key = folder_key(path);
    ws.folders.retain(|f| folder_key(f) != key);
    // Without its topic folder, a learning topic is an ordinary workspace again.
    if ws.topic.as_deref().is_some_and(|t| folder_key(t) == key) {
        ws.topic = None;
    }
    Ok(())
}

pub fn set_theme(config: &mut AppConfig, theme: &str) -> AppResult<()> {
    match theme {
        "system" | "light" | "dark" => {
            config.theme = theme.to_string();
            Ok(())
        }
        _ => Err(AppError::invalid("未知的外觀設定")),
    }
}

/// A folder with this name beside the program makes it portable: settings
/// are kept there instead of in the user's profile.
pub const PORTABLE_DIR: &str = "driftmd-data";

/// The folder's name from when the program was called md-space; a portable
/// copy made then keeps working.
pub const LEGACY_PORTABLE_DIR: &str = "md-space-data";

/// The portable settings folder of the program at `exe`, if it has one.
pub fn portable_dir(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    let beside = exe.parent()?;
    [PORTABLE_DIR, LEGACY_PORTABLE_DIR]
        .into_iter()
        .map(|name| beside.join(name))
        .find(|dir| dir.is_dir())
}

/// Settings were kept under another name before the program was renamed.
/// The first time the new place is used, copy them over (the old ones are
/// left where they are). Returns whether anything was copied.
pub fn adopt_legacy_settings(new_dir: &std::path::Path, legacy_dir: &std::path::Path) -> bool {
    if new_dir.join("workspaces.json").exists() || !legacy_dir.join("workspaces.json").is_file() {
        return false;
    }
    fn copy_all(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let target = to.join(entry.file_name());
            if kind.is_dir() {
                copy_all(&entry.path(), &target)?;
            } else if kind.is_file() {
                std::fs::copy(entry.path(), &target)?;
            }
        }
        Ok(())
    }
    // The agent environments go first, the list of workspaces last: if the
    // copy is cut short, the next start tries again from the beginning.
    let agents = legacy_dir.join("agents");
    if agents.is_dir() && copy_all(&agents, &new_dir.join("agents")).is_err() {
        return false;
    }
    std::fs::create_dir_all(new_dir).is_ok()
        && std::fs::copy(legacy_dir.join("workspaces.json"), new_dir.join("workspaces.json")).is_ok()
}

/// Where settings are kept: where `DRIFTMD_CONFIG_DIR` says (tests), else
/// the portable folder, else the system's place for this application.
pub fn settings_dir(
    overridden: Option<std::ffi::OsString>,
    portable: Option<std::path::PathBuf>,
    system: impl FnOnce() -> Option<std::path::PathBuf>,
) -> Option<std::path::PathBuf> {
    match overridden {
        Some(dir) if !dir.is_empty() => Some(std::path::PathBuf::from(dir)),
        _ => portable.or_else(system),
    }
}

/// Narrowest and widest the left document may get, as a share of the width.
pub const SPLIT_MIN: f64 = 0.2;
pub const SPLIT_MAX: f64 = 0.8;

pub fn set_split_ratio(config: &mut AppConfig, ratio: f64) -> AppResult<()> {
    if !ratio.is_finite() {
        return Err(AppError::invalid("無效的分隔位置"));
    }
    config.split_ratio = ratio.clamp(SPLIT_MIN, SPLIT_MAX);
    Ok(())
}

pub fn set_content_width(config: &mut AppConfig, width: &str) -> AppResult<()> {
    match width {
        "normal" | "wide" | "full" => {
            config.content_width = width.to_string();
            Ok(())
        }
        _ => Err(AppError::invalid("未知的內文寬度設定")),
    }
}

pub fn save_ui_state(
    config: &mut AppConfig,
    id: &str,
    last_opened_file: Option<String>,
    open_files: Vec<String>,
    expanded: Vec<String>,
    right_files: Vec<String>,
    beside_file: Option<String>,
    active_side: &str,
) -> AppResult<()> {
    let ws = find(config, id)?;
    ws.last_opened_file = last_opened_file;
    // The right group shows one of its own documents, or does not exist.
    ws.beside_file = beside_file.filter(|b| right_files.contains(b));
    if ws.beside_file.is_none() {
        ws.beside_file = right_files.last().cloned();
    }
    ws.active_side = if !right_files.is_empty() && active_side == "right" {
        "right".to_string()
    } else {
        String::new()
    };
    ws.right_files = right_files;
    ws.open_files = open_files;
    ws.expanded = expanded;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_before_the_rename_are_copied_once() {
        let tmp = tempfile::tempdir().unwrap();
        let old = tmp.path().join("dev.mdspace.editor");
        let new = tmp.path().join("dev.driftmd.editor");
        // Nothing to take over.
        assert!(!adopt_legacy_settings(&new, &old));
        assert!(!new.exists());

        std::fs::create_dir_all(old.join("agents").join("ws1")).unwrap();
        std::fs::write(old.join("workspaces.json"), "{\"old\":1}").unwrap();
        std::fs::write(old.join("agents").join("ws1").join("CLAUDE.md"), "mine").unwrap();
        assert!(adopt_legacy_settings(&new, &old));
        assert_eq!(std::fs::read_to_string(new.join("workspaces.json")).unwrap(), "{\"old\":1}");
        assert_eq!(std::fs::read_to_string(new.join("agents").join("ws1").join("CLAUDE.md")).unwrap(), "mine");
        // The old settings stay where they were.
        assert!(old.join("workspaces.json").is_file());

        // Settings made since are never overwritten.
        std::fs::write(new.join("workspaces.json"), "{\"new\":2}").unwrap();
        std::fs::write(old.join("workspaces.json"), "{\"old\":3}").unwrap();
        assert!(!adopt_legacy_settings(&new, &old));
        assert_eq!(std::fs::read_to_string(new.join("workspaces.json")).unwrap(), "{\"new\":2}");
    }

    #[test]
    fn a_portable_folder_under_the_old_name_still_counts() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("DriftMD.exe");
        assert_eq!(portable_dir(&exe), None);
        std::fs::create_dir(tmp.path().join("md-space-data")).unwrap();
        assert_eq!(portable_dir(&exe), Some(tmp.path().join("md-space-data")));
        std::fs::create_dir(tmp.path().join("driftmd-data")).unwrap();
        assert_eq!(portable_dir(&exe), Some(tmp.path().join("driftmd-data")));
    }

    #[test]
    fn create_sets_active_and_rejects_blank_name() {
        let mut c = AppConfig::default();
        let id = create_workspace(&mut c, "  Notes ").unwrap();
        assert_eq!(c.workspaces[0].name, "Notes");
        assert_eq!(c.active_workspace_id, Some(id));
        assert_eq!(create_workspace(&mut c, "   ").unwrap_err().kind, "invalid");
    }

    #[test]
    fn delete_active_falls_back_to_first_remaining() {
        let mut c = AppConfig::default();
        let a = create_workspace(&mut c, "a").unwrap();
        let b = create_workspace(&mut c, "b").unwrap();
        delete_workspace(&mut c, &b).unwrap();
        assert_eq!(c.active_workspace_id, Some(a.clone()));
        delete_workspace(&mut c, &a).unwrap();
        assert_eq!(c.active_workspace_id, None);
        assert_eq!(delete_workspace(&mut c, &a).unwrap_err().kind, "not_found");
    }

    #[test]
    fn add_folder_rejects_duplicates_and_non_directories() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().to_string_lossy().to_string();
        let mut c = AppConfig::default();
        let id = create_workspace(&mut c, "a").unwrap();
        add_folder(&mut c, &id, &p).unwrap();
        let with_slash = format!("{p}{}", std::path::MAIN_SEPARATOR);
        assert_eq!(add_folder(&mut c, &id, &with_slash).unwrap_err().kind, "invalid");
        let missing = dir.path().join("nope").to_string_lossy().to_string();
        assert_eq!(add_folder(&mut c, &id, &missing).unwrap_err().kind, "invalid");
        assert_eq!(c.workspaces[0].folders.len(), 1);
        remove_folder(&mut c, &id, &p).unwrap();
        assert!(c.workspaces[0].folders.is_empty());
    }

    #[test]
    fn removing_the_topic_folder_makes_an_ordinary_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let (t, other) = (dir.path().join("t"), dir.path().join("o"));
        std::fs::create_dir_all(&t).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let (t, other) = (t.to_string_lossy().to_string(), other.to_string_lossy().to_string());
        let mut c = AppConfig::default();
        let id = create_workspace(&mut c, "a").unwrap();
        add_folder(&mut c, &id, &t).unwrap();
        add_folder(&mut c, &id, &other).unwrap();
        c.workspaces[0].topic = Some(t.clone());
        remove_folder(&mut c, &id, &other).unwrap();
        assert_eq!(c.workspaces[0].topic.as_deref(), Some(t.as_str()));
        remove_folder(&mut c, &id, &t.to_uppercase()).unwrap();
        assert_eq!(c.workspaces[0].topic, None);
    }

    #[test]
    fn save_and_load_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sub").join("workspaces.json");
        let mut c = AppConfig::default();
        let id = create_workspace(&mut c, "a").unwrap();
        save_ui_state(&mut c, &id, Some("x.md".into()), vec!["x.md".into(), "y.md".into()], vec!["d".into()], vec![], None, "").unwrap();
        assert_eq!(c.workspaces[0].open_files, ["x.md", "y.md"]);
        save(&file, &c).unwrap();
        assert_eq!(load(&file), c);
    }

    #[test]
    fn split_is_remembered_only_when_it_makes_sense() {
        let mut c = AppConfig::default();
        create_workspace(&mut c, "w").unwrap();
        let id = c.workspaces[0].id.clone();
        let files = vec!["a.md".to_string(), "b.md".to_string()];
        let save = |c: &mut AppConfig, right: &[&str], beside: Option<&str>, side: &str| {
            let right = right.iter().map(|s| s.to_string()).collect();
            save_ui_state(c, &id, Some("a.md".into()), files.clone(), vec![], right, beside.map(String::from), side)
                .unwrap();
        };
        // The same document may be open in both groups.
        save(&mut c, &["a.md", "c.md"], Some("a.md"), "right");
        assert_eq!(c.workspaces[0].right_files, ["a.md", "c.md"]);
        assert_eq!(c.workspaces[0].beside_file.as_deref(), Some("a.md"));
        assert_eq!(c.workspaces[0].active_side, "right");
        save(&mut c, &["c.md"], Some("c.md"), "left");
        assert_eq!(c.workspaces[0].active_side, "");
        // The shown document must be one of the group's; else its last one is.
        save(&mut c, &["c.md", "d.md"], Some("zzz.md"), "right");
        assert_eq!(c.workspaces[0].beside_file.as_deref(), Some("d.md"));
        // No right group: nothing beside, focus on the left.
        save(&mut c, &[], Some("b.md"), "right");
        assert_eq!(
            (c.workspaces[0].beside_file.clone(), c.workspaces[0].active_side.as_str(), c.workspaces[0].right_files.len()),
            (None, "", 0)
        );

        set_split_ratio(&mut c, 0.3).unwrap();
        assert_eq!(c.split_ratio, 0.3);
        set_split_ratio(&mut c, 0.01).unwrap();
        assert_eq!(c.split_ratio, SPLIT_MIN);
        set_split_ratio(&mut c, 7.0).unwrap();
        assert_eq!(c.split_ratio, SPLIT_MAX);
        assert!(set_split_ratio(&mut c, f64::NAN).is_err());
        // settings written before this existed still load
        let old: AppConfig = serde_json::from_str(r#"{"workspaces":[{"id":"x","name":"n"}]}"#).unwrap();
        assert_eq!((old.split_ratio, old.workspaces[0].beside_file.clone()), (0.0, None));
    }

    #[test]
    fn a_data_folder_beside_the_program_makes_it_portable() {
        let tmp = tempfile::tempdir().unwrap();
        let exe = tmp.path().join("driftmd.exe");
        assert_eq!(portable_dir(&exe), None);
        // A file of that name does not count.
        std::fs::write(tmp.path().join(PORTABLE_DIR), "x").unwrap();
        assert_eq!(portable_dir(&exe), None);
        std::fs::remove_file(tmp.path().join(PORTABLE_DIR)).unwrap();
        std::fs::create_dir(tmp.path().join(PORTABLE_DIR)).unwrap();
        let data = tmp.path().join(PORTABLE_DIR);
        assert_eq!(portable_dir(&exe), Some(data.clone()));

        let system = || Some(std::path::PathBuf::from("system"));
        assert_eq!(settings_dir(None, None, system), Some("system".into()));
        assert_eq!(settings_dir(None, Some(data.clone()), system), Some(data.clone()));
        assert_eq!(settings_dir(Some("".into()), Some(data.clone()), system), Some(data.clone()));
        assert_eq!(settings_dir(Some("over".into()), Some(data), system), Some("over".into()));
    }

    #[test]
    fn content_width_accepts_only_known_values() {
        let mut c = AppConfig::default();
        set_content_width(&mut c, "full").unwrap();
        assert_eq!(c.content_width, "full");
        assert_eq!(set_content_width(&mut c, "huge").unwrap_err().kind, "invalid");
        assert_eq!(c.content_width, "full");
        // settings written before this existed still load
        let old: AppConfig = serde_json::from_str(r#"{"workspaces":[]}"#).unwrap();
        assert_eq!(old.content_width, "");
    }

    #[test]
    fn theme_accepts_only_known_values() {
        let mut c = AppConfig::default();
        set_theme(&mut c, "dark").unwrap();
        assert_eq!(c.theme, "dark");
        assert_eq!(set_theme(&mut c, "neon").unwrap_err().kind, "invalid");
        assert_eq!(c.theme, "dark");
        // settings written before themes existed still load
        let old: AppConfig = serde_json::from_str(r#"{"workspaces":[],"sidebarCollapsed":true}"#).unwrap();
        assert_eq!(old.theme, "");
        assert!(old.sidebar_collapsed);
    }

    #[test]
    fn load_missing_or_corrupt_gives_default() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("workspaces.json");
        assert_eq!(load(&file), AppConfig::default());
        std::fs::write(&file, "{not json").unwrap();
        assert_eq!(load(&file), AppConfig::default());
    }
}
