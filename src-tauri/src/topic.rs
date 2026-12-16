//! Learning topics: a workspace built around one topic folder with a fixed
//! layout that DriftMD and the agent both work by. Everything about the
//! topic lives in its files, so the folder carries it to another machine.

use crate::models::{AppError, AppResult};
use std::path::{Path, PathBuf};

/// The topic's home page: goal, mode, concept index and open questions.
pub const MAP_FILE: &str = "主題地圖.md";
/// One note per source of learning material.
pub const SOURCES: &str = "來源";
/// One note per concept.
pub const CONCEPTS: &str = "概念";
/// One entry per round of learning.
pub const JOURNAL: &str = "學習日誌";
/// Step-by-step interactive breakdowns of concepts.
pub const BLUEPRINTS: &str = "藍圖";

pub const FOLDERS: [&str; 4] = [SOURCES, CONCEPTS, JOURNAL, BLUEPRINTS];

/// What the user says about a topic when creating it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TopicInfo {
    pub name: String,
    pub goal: String,
    /// "精熟" or "探索".
    pub mode: String,
    /// Mastery only, optional: YYYY-MM-DD.
    pub target_date: String,
    /// Mastery only, optional: what is covered, such as an exam syllabus.
    pub scope: String,
    /// The day the topic is created: YYYY-MM-DD.
    pub created: String,
}

pub fn check_mode(mode: &str) -> AppResult<&str> {
    match mode {
        "精熟" | "探索" => Ok(mode),
        _ => Err(AppError::invalid("學習模式只能是「精熟」或「探索」")),
    }
}

/// A front matter value written on one line; quoted when it could be read
/// as something other than plain text.
fn scalar(value: &str) -> String {
    let value = value.replace(['\r', '\n'], " ");
    let value = value.trim();
    let risky = value.is_empty()
        || value.starts_with(['[', '{', '&', '*', '!', '|', '>', '%', '@', '`', '"', '\'', '#', '-', '?'])
        || value.contains(": ")
        || value.contains(" #")
        || value.ends_with(':');
    if risky && !value.is_empty() {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        value.to_string()
    }
}

/// Properties whose value names a concept: a note's parent concept, and the
/// concept a blueprint breaks down. `關係` holds `type: name` pairs.
const NAME_KEYS: [&str; 2] = ["上層概念", "概念"];
const RELATIONS_KEY: &str = "關係";

/// The concept name a property value gives, without quotes, a trailing
/// comment or a `.md` extension; lowercased for comparing.
fn name_key(value: &str) -> String {
    let value = value.trim();
    let bare = if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')))
    {
        value[1..value.len() - 1].replace("\\\"", "\"").replace("''", "'")
    } else {
        match value.find(" #") {
            Some(at) => value[..at].trim_end().to_string(),
            None => value.to_string(),
        }
    };
    let lower = bare.trim().to_lowercase();
    lower
        .strip_suffix(".markdown")
        .or_else(|| lower.strip_suffix(".md"))
        .unwrap_or(&lower)
        .to_string()
}

/// `value` with the name in it changed to `new`, written the way the old one
/// was: same quotes, extension and trailing comment.
fn renamed_value(value: &str, new: &str) -> String {
    let lead = &value[..value.len() - value.trim_start().len()];
    let trimmed = value.trim();
    let quoted = trimmed.starts_with(['"', '\'']);
    let (core, comment) = match trimmed.find(" #") {
        Some(at) if !quoted => (trimmed[..at].trim_end(), &trimmed[at..]),
        _ => (trimmed, ""),
    };
    let inner = core.trim_matches(['"', '\'']);
    let ext = [".markdown", ".md"]
        .into_iter()
        .find(|e| inner.to_lowercase().ends_with(e))
        .map(|e| &inner[inner.len() - e.len()..])
        .unwrap_or("");
    let name = format!("{new}{ext}");
    if trimmed.starts_with('"') {
        format!("{lead}\"{}\"", name.replace('\\', "\\\\").replace('"', "\\\""))
    } else if trimmed.starts_with('\'') {
        format!("{lead}'{}'", name.replace('\'', "''"))
    } else {
        format!("{lead}{}{comment}", scalar(&name))
    }
}

/// A note's text with the concept `old` renamed to `new` in its properties
/// (`上層概念`, `概念` and the targets of `關係`), and how many values
/// changed; None when no property names `old`. Nothing else in the note
/// changes, not even a mention of the name in its body.
pub fn rename_concept_text(text: &str, old: &str, new: &str) -> Option<(String, usize)> {
    let old = name_key(old);
    if old.is_empty() || old == name_key(new) {
        return None;
    }
    let body_start = text.strip_prefix('\u{feff}').map_or(0, |_| '\u{feff}'.len_utf8());
    let lines: Vec<&str> = text[body_start..].split_inclusive('\n').collect();
    if lines.first().is_none_or(|l| l.trim_end() != "---") {
        return None;
    }
    let mut out = String::with_capacity(text.len());
    out.push_str(&text[..body_start]);
    out.push_str(lines[0]);
    let mut changed = 0;
    let mut in_relations = false;
    let mut closed = false;
    for line in &lines[1..] {
        if closed {
            out.push_str(line);
            continue;
        }
        let content = line.trim_end_matches(['\n', '\r']);
        let eol = &line[content.len()..];
        if content.trim_end() == "---" {
            closed = true;
            out.push_str(line);
            continue;
        }
        let trimmed = content.trim_start();
        // A list item may sit at the key's own indentation in YAML.
        let in_list = content.starts_with([' ', '\t']) || trimmed.starts_with("- ");
        if !in_list && !content.trim().is_empty() {
            in_relations = false;
        }
        // `key: value`, optionally after `- ` in a list item.
        let item = if in_list { trimmed.strip_prefix("- ").unwrap_or(trimmed) } else { trimmed };
        let replaced = item.find(':').and_then(|colon| {
            let key = item[..colon].trim();
            let value = &item[colon + 1..];
            let wanted = if in_list {
                in_relations
            } else {
                if key == RELATIONS_KEY && value.trim().is_empty() {
                    in_relations = true;
                }
                NAME_KEYS.contains(&key)
            };
            (wanted && !value.trim().is_empty() && name_key(value) == old).then(|| {
                let at = content.len() - item.len() + colon + 1;
                format!("{}{}", &content[..at], renamed_value(value, new))
            })
        });
        match replaced {
            Some(line) => {
                out.push_str(&line);
                out.push_str(eol);
                changed += 1;
            }
            None => out.push_str(line),
        }
    }
    (closed && changed > 0).then_some((out, changed))
}

/// The first version of a topic's map.
pub fn map_text(info: &TopicInfo) -> String {
    let mastery = info.mode == "精熟";
    let mut front = vec![
        "---".to_string(),
        "類型: 學習主題".to_string(),
        format!("主題: {}", scalar(&info.name)),
        if info.goal.trim().is_empty() {
            "學習目標:".to_string()
        } else {
            format!("學習目標: {}", scalar(&info.goal))
        },
        format!("模式: {}", info.mode),
    ];
    if mastery && !info.target_date.trim().is_empty() {
        front.push(format!("目標日期: {}", info.target_date.trim()));
    }
    front.push(format!("建立日期: {}", info.created));
    front.push("---".to_string());

    let mut body = vec![
        String::new(),
        format!("# {}", info.name.trim()),
        String::new(),
        "## 學習目標".to_string(),
        String::new(),
        if info.goal.trim().is_empty() {
            "（還沒寫下學習目標。用一句話寫在這裡，也寫進檔案開頭的「學習目標」。）".to_string()
        } else {
            info.goal.trim().to_string()
        },
        String::new(),
        "- 目前模式：寫在檔案開頭的「模式」（精熟／探索），可以隨時切換。".to_string(),
    ];
    if mastery && !info.target_date.trim().is_empty() {
        body.push(format!("- 目標日期：{}", info.target_date.trim()));
    }
    if mastery && !info.scope.trim().is_empty() {
        body.push(String::new());
        body.push("## 範圍".to_string());
        body.push(String::new());
        body.push(info.scope.trim().replace("\r\n", "\n"));
    }
    body.extend([
        String::new(),
        "## 概念索引".to_string(),
        String::new(),
        "這裡列出所有概念筆記的連結，依子主題分組（每個分組一個「###」小標題）。".to_string(),
        String::new(),
        "## 待解問題".to_string(),
        String::new(),
        "這裡列出還沒弄懂、還沒研究的問題（核取清單），解決後打勾並連到答案所在的筆記。".to_string(),
        String::new(),
    ]);
    format!("{}\n{}", front.join("\n"), body.join("\n"))
}

/// Give `dir` the topic layout: whatever is missing is added, nothing that is
/// there is changed. Returns the path of the map.
pub fn scaffold(dir: &Path, info: &TopicInfo) -> AppResult<PathBuf> {
    if !dir.is_dir() {
        return Err(AppError::not_found("找不到主題資料夾"));
    }
    for folder in FOLDERS {
        let path = dir.join(folder);
        if !path.exists() {
            std::fs::create_dir(&path).map_err(AppError::io)?;
        }
    }
    let map = dir.join(MAP_FILE);
    if !map.exists() {
        // An existing map (a topic added again) is kept as it is.
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&map) {
            Ok(mut file) => {
                use std::io::Write;
                file.write_all(map_text(info).as_bytes()).map_err(AppError::io)?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(AppError::io(e)),
        }
    }
    Ok(map)
}

/// When the topic's notes and its journal last changed (ms since 1970; 0
/// when there are none), to tell whether a round was integrated.
#[derive(Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changes {
    pub latest_note: u64,
    pub latest_journal: u64,
}

pub fn changes(dir: &Path) -> Changes {
    fn walk(dir: &Path, in_journal: bool, out: &mut Changes) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if kind.is_dir() && !crate::tree::is_ignored_dir(&name) {
                walk(&path, in_journal || (dir_is_topic_root(dir, &path) && name == JOURNAL), out);
            } else if kind.is_file() && crate::fsops::is_markdown(&path) {
                let mtime = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                let slot = if in_journal { &mut out.latest_journal } else { &mut out.latest_note };
                *slot = (*slot).max(mtime);
            }
        }
    }
    // Only the topic folder's own 學習日誌 is the journal.
    fn dir_is_topic_root(dir: &Path, child: &Path) -> bool {
        child.parent() == Some(dir)
    }
    let mut out = Changes::default();
    walk(dir, false, &mut out);
    out
}

/// Make a new topic folder named after the topic in `parent`.
pub fn new_folder(parent: &Path, name: &str) -> AppResult<PathBuf> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("請輸入主題名稱"));
    }
    if name.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c)) || name.ends_with('.') {
        return Err(AppError::invalid(
            r#"主題名稱會成為資料夾名稱，不可包含 \ / : * ? " < > |，也不可以「.」結尾"#,
        ));
    }
    if !parent.is_dir() {
        return Err(AppError::not_found("找不到要放主題資料夾的位置"));
    }
    let dir = parent.join(name);
    if dir.exists() {
        return Err(AppError::invalid(format!(
            "「{name}」已經存在。要沿用它，請改選「使用既有的資料夾」"
        )));
    }
    std::fs::create_dir(&dir).map_err(AppError::io)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(mode: &str) -> TopicInfo {
        TopicInfo {
            name: "AWS 解決方案架構師".into(),
            goal: "兩個月後通過考試".into(),
            mode: mode.into(),
            target_date: "2027-02-15".into(),
            scope: "1. 設計安全的架構\n2. 設計可靠的架構".into(),
            created: "2026-12-15".into(),
        }
    }

    #[test]
    fn the_map_holds_the_goal_mode_and_empty_sections() {
        let text = map_text(&info("精熟"));
        assert!(text.starts_with("---\n類型: 學習主題\n主題: AWS 解決方案架構師\n學習目標: 兩個月後通過考試\n模式: 精熟\n目標日期: 2027-02-15\n建立日期: 2026-12-15\n---\n"));
        assert!(text.contains("\n# AWS 解決方案架構師\n"));
        assert!(text.contains("\n## 範圍\n\n1. 設計安全的架構\n2. 設計可靠的架構\n"));
        assert!(text.contains("\n## 概念索引\n\n這裡列出所有概念筆記的連結"));
        assert!(text.contains("\n## 待解問題\n\n這裡列出還沒弄懂"));
    }

    #[test]
    fn exploring_has_no_date_or_scope() {
        let text = map_text(&info("探索"));
        assert!(text.contains("模式: 探索\n"));
        assert!(!text.contains("目標日期") && !text.contains("## 範圍"));
    }

    #[test]
    fn values_that_yaml_would_misread_are_quoted() {
        assert_eq!(scalar("平常的目標"), "平常的目標");
        assert_eq!(scalar("[重點] 考試"), "\"[重點] 考試\"");
        assert_eq!(scalar("目標: 通過"), "\"目標: 通過\"");
        assert_eq!(scalar("說 \"好\"\n第二行"), "說 \"好\" 第二行");
        assert_eq!(scalar("\"引號\" 開頭"), "\"\\\"引號\\\" 開頭\"");
    }

    #[test]
    fn scaffold_adds_only_what_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let topic = dir.path().join("認知科學");
        std::fs::create_dir_all(topic.join("概念")).unwrap();
        std::fs::write(topic.join("概念").join("記憶.md"), "mine").unwrap();
        std::fs::write(topic.join("零散筆記.md"), "old").unwrap();
        let map = scaffold(&topic, &info("探索")).unwrap();
        assert_eq!(map, topic.join(MAP_FILE));
        for folder in FOLDERS {
            assert!(topic.join(folder).is_dir(), "{folder}");
        }
        assert_eq!(std::fs::read_to_string(topic.join("概念").join("記憶.md")).unwrap(), "mine");
        assert_eq!(std::fs::read_to_string(topic.join("零散筆記.md")).unwrap(), "old");

        // An existing map is used as it is.
        std::fs::write(&map, "my map").unwrap();
        scaffold(&topic, &info("精熟")).unwrap();
        assert_eq!(std::fs::read_to_string(&map).unwrap(), "my map");
    }

    #[test]
    fn changes_tell_notes_from_the_journal() {
        let dir = tempfile::tempdir().unwrap();
        let topic = dir.path();
        scaffold(topic, &info("探索")).unwrap();
        let empty = changes(topic);
        assert!(empty.latest_note > 0 && empty.latest_journal == 0);
        std::fs::write(topic.join(JOURNAL).join("2026-12-15.md"), "x").unwrap();
        std::fs::create_dir_all(topic.join(CONCEPTS).join(JOURNAL)).unwrap();
        std::fs::write(topic.join(CONCEPTS).join(JOURNAL).join("not-journal.md"), "x").unwrap();
        let both = changes(topic);
        assert!(both.latest_journal > 0);
        assert!(both.latest_note >= empty.latest_note);
    }

    #[test]
    fn a_new_topic_folder_is_never_one_that_exists() {
        let dir = tempfile::tempdir().unwrap();
        let made = new_folder(dir.path(), " 系統設計 ").unwrap();
        assert_eq!(made, dir.path().join("系統設計"));
        assert_eq!(new_folder(dir.path(), "系統設計").unwrap_err().kind, "invalid");
        for bad in ["", "a/b", "x:y", "end."] {
            assert_eq!(new_folder(dir.path(), bad).unwrap_err().kind, "invalid", "{bad:?}");
        }
    }

    #[test]
    fn a_blank_map_has_no_goal_yet() {
        let mut blank = info("探索");
        blank.goal = String::new();
        let text = map_text(&blank);
        assert!(text.contains("\n學習目標:\n"), "{text}");
        assert!(text.contains("還沒寫下學習目標"));
    }

    #[test]
    fn a_renamed_concept_is_renamed_in_properties_only() {
        let text = "---\r\n成熟度: 種子\r\n上層概念: 閉包\r\n關係:\r\n  - 前置知識: 閉包\r\n  - 對比: \"Closure\"\r\n  - 相關: 作用域\r\n---\r\n\r\n閉包這個詞留著。\r\n";
        let (out, n) = rename_concept_text(text, "閉包", "Closure 閉包").unwrap();
        assert_eq!(n, 2);
        assert_eq!(
            out,
            "---\r\n成熟度: 種子\r\n上層概念: Closure 閉包\r\n關係:\r\n  - 前置知識: Closure 閉包\r\n  - 對比: \"Closure\"\r\n  - 相關: 作用域\r\n---\r\n\r\n閉包這個詞留著。\r\n"
        );
        // Quotes, an extension, a comment and letter case are kept or ignored.
        let text = "---\n上層概念: \"Scope\"\n概念: scope.md # 舊名\n關係:\n- 對比: 'SCOPE'\n---\n";
        assert_eq!(
            rename_concept_text(text, "scope", "範圍: 2").unwrap().0,
            "---\n上層概念: \"範圍: 2\"\n概念: \"範圍: 2.md\" # 舊名\n關係:\n- 對比: '範圍: 2'\n---\n"
        );
        // Other properties and notes without properties are left alone.
        assert_eq!(rename_concept_text("---\n主題: 閉包\n---\n", "閉包", "x"), None);
        assert_eq!(rename_concept_text("上層概念: 閉包\n", "閉包", "x"), None);
        assert_eq!(rename_concept_text("---\n上層概念: 閉包\n", "閉包", "x"), None);
        assert_eq!(rename_concept_text("---\n上層概念: 閉包\n---\n", "閉包", "閉包"), None);
        let after = "---\n關係:\n  - 對比: a\n上層概念: 閉包\n標籤:\n  - 前置知識: 閉包\n---\n";
        assert_eq!(rename_concept_text(after, "閉包", "b").unwrap().0, "---\n關係:\n  - 對比: a\n上層概念: b\n標籤:\n  - 前置知識: 閉包\n---\n");
    }
}
