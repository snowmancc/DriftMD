//! Reorganization plans: the agent may not move, rename or delete files, so
//! it writes down how it would reorganize them, and the user looks the plan
//! over in DriftMD and applies it (see `reorg`).

use crate::relink::is_inside;
use crate::reorg::{touches_topic_layout, Scope, Step};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
struct RawPlan {
    #[serde(default, alias = "說明")]
    summary: String,
    #[serde(alias = "步驟")]
    steps: Vec<RawStep>,
}

#[derive(Deserialize)]
struct RawStep {
    #[serde(default, alias = "動作")]
    op: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    from: Option<String>,
    #[serde(default)]
    to: Option<String>,
    /// For a rename: the new name instead of the full `to`.
    #[serde(default)]
    name: Option<String>,
    #[serde(default, alias = "理由")]
    reason: String,
}

/// One item of a plan as the plan screen shows it.
#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    /// "mkdir", "move", "rename" or "delete"; what the agent wrote when it is
    /// none of these.
    pub op: String,
    /// The folder made, the item moved or renamed, or the item deleted.
    pub path: String,
    /// Where it goes, for a move or a rename.
    pub to: Option<String>,
    pub reason: String,
    /// Whether the item is a folder (for a folder to be made: true).
    pub is_dir: bool,
    /// Whether it changes the fixed layout of the learning topic.
    pub layout: bool,
    /// Earlier items this one cannot be done without.
    pub needs: Vec<usize>,
    /// Why the item can never be done as written, if so.
    pub invalid: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// Changes whenever the plan file does.
    pub stamp: String,
    pub summary: String,
    pub items: Vec<PlanItem>,
    /// Why the file could not be read as a plan, if so.
    pub error: Option<String>,
}

/// Something that changes as soon as the plan file is rewritten.
pub fn stamp(file: &Path) -> Option<String> {
    let meta = std::fs::metadata(file).ok()?;
    let time = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(format!("{time}-{}", meta.len()))
}

fn path_of(text: &str) -> PathBuf {
    PathBuf::from(text.trim().replace('/', std::path::MAIN_SEPARATOR_STR))
}

fn step_of(raw: &RawStep) -> Result<Step, String> {
    let need = |value: &Option<String>, what: &str| match value.as_deref().map(str::trim) {
        Some(v) if !v.is_empty() => Ok(path_of(v)),
        _ => Err(format!("缺少{what}")),
    };
    match raw.op.trim().to_lowercase().as_str() {
        "mkdir" | "建立資料夾" => need(&raw.path, "要建立的資料夾路徑").map(Step::Mkdir),
        "delete" | "刪除" => need(&raw.path.clone().or_else(|| raw.from.clone()), "要刪除的路徑").map(Step::Delete),
        op @ ("move" | "搬移" | "rename" | "改名") => {
            let from = need(&raw.from.clone().or_else(|| raw.path.clone()), "原本的路徑")?;
            let rename = matches!(op, "rename" | "改名");
            let to = match (&raw.to, &raw.name) {
                (Some(to), _) if !to.trim().is_empty() => path_of(to),
                (_, Some(name)) if rename && !name.trim().is_empty() => from.with_file_name(name.trim()),
                _ => return Err("缺少新的路徑".to_string()),
            };
            Ok(Step::Move { from, to, rename })
        }
        "" => Err("沒有寫要做什麼".to_string()),
        other => Err(format!("不認得的操作「{other}」")),
    }
}

/// The steps of a plan file, each as a step or the reason it is not one.
pub struct Parsed {
    pub summary: String,
    pub steps: Vec<(Result<Step, String>, String, String)>,
}

pub fn parse(text: &str) -> Result<Parsed, String> {
    let raw: RawPlan = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("計畫檔的格式不正確：{e}"))?;
    Ok(Parsed {
        summary: raw.summary.trim().to_string(),
        steps: raw
            .steps
            .iter()
            .map(|r| (step_of(r), r.op.trim().to_lowercase(), r.reason.trim().to_string()))
            .collect(),
    })
}

/// For each step, the earlier steps that make what it starts from or where
/// it goes: a folder it moves into, or an item made or moved by an earlier
/// step that it moves again or deletes.
pub fn needs(steps: &[Option<Step>]) -> Vec<Vec<usize>> {
    let made = |s: &Step| match s {
        Step::Mkdir(p) => Some(p.clone()),
        Step::Move { to, .. } => Some(to.clone()),
        Step::Delete(_) => None,
    };
    let uses = |s: &Step| -> Vec<PathBuf> {
        match s {
            Step::Mkdir(p) => p.parent().map(Path::to_path_buf).into_iter().collect(),
            Step::Delete(p) => vec![p.clone()],
            Step::Move { from, to, .. } => {
                let mut out = vec![from.clone()];
                out.extend(to.parent().map(Path::to_path_buf));
                out
            }
        }
    };
    steps
        .iter()
        .enumerate()
        .map(|(j, step)| {
            let Some(step) = step else {
                return Vec::new();
            };
            let used = uses(step);
            (0..j)
                .filter(|&i| {
                    steps[i]
                        .as_ref()
                        .and_then(made)
                        .is_some_and(|m| used.iter().any(|u| is_inside(u, &m)))
                })
                .collect()
        })
        .collect()
}

/// Read the plan file for the plan screen; None when there is none.
pub fn read(file: &Path, scope: &Scope) -> Option<Plan> {
    let stamp = stamp(file)?;
    let text = std::fs::read(file).ok().map(|b| String::from_utf8_lossy(&b).to_string())?;
    let parsed = match parse(&text) {
        Ok(p) => p,
        Err(error) => {
            return Some(Plan { stamp, summary: String::new(), items: Vec::new(), error: Some(error) });
        }
    };
    let steps: Vec<Option<Step>> = parsed.steps.iter().map(|(s, _, _)| s.as_ref().ok().cloned()).collect();
    let needs = needs(&steps);
    let items = parsed
        .steps
        .into_iter()
        .zip(needs)
        .map(|((step, op, reason), needs)| match step {
            Ok(step) => {
                let (op, path, to) = match &step {
                    Step::Mkdir(p) => ("mkdir", p, None),
                    Step::Delete(p) => ("delete", p, None),
                    Step::Move { from, to, rename } => (if *rename { "rename" } else { "move" }, from, Some(to)),
                };
                PlanItem {
                    op: op.to_string(),
                    path: path.to_string_lossy().to_string(),
                    to: to.map(|t| t.to_string_lossy().to_string()),
                    reason,
                    is_dir: matches!(step, Step::Mkdir(_)) || path.is_dir(),
                    layout: touches_topic_layout(&step, scope),
                    needs,
                    invalid: None,
                }
            }
            Err(invalid) => PlanItem {
                op,
                path: String::new(),
                to: None,
                reason,
                is_dir: false,
                layout: false,
                needs,
                invalid: Some(invalid),
            },
        })
        .collect();
    Some(Plan { stamp, summary: parsed.summary, items, error: None })
}

/// The steps of the plan file whose index is selected, in order, with their
/// index; steps that are not steps are left out.
pub fn selected_steps(file: &Path, selected: &[bool]) -> Result<Vec<(usize, Step)>, String> {
    let text = std::fs::read_to_string(file).map_err(|_| "找不到整理計畫".to_string())?;
    let parsed = parse(&text)?;
    Ok(parsed
        .steps
        .into_iter()
        .enumerate()
        .filter(|(i, _)| selected.get(*i).copied().unwrap_or(false))
        .filter_map(|(i, (step, _, _))| step.ok().map(|s| (i, s)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plan_is_read_leniently() {
        let text = r#"{
          "summary": "整理",
          "steps": [
            { "op": "mkdir", "path": "C:/n/非同步", "reason": "新資料夾" },
            { "op": "move", "from": "C:\\n\\a.md", "to": "C:/n/非同步/a.md", "reason": "歸類" },
            { "op": "rename", "from": "C:/n/b.md", "name": "閉包.md" },
            { "op": "delete", "path": "C:/n/old.md", "reason": "過時" },
            { "op": "copy", "from": "C:/n/c.md", "to": "C:/n/d.md" },
            { "op": "move", "from": "C:/n/c.md" }
          ]
        }"#;
        let parsed = parse(text).unwrap();
        assert_eq!(parsed.summary, "整理");
        let steps: Vec<Option<Step>> = parsed.steps.iter().map(|(s, _, _)| s.as_ref().ok().cloned()).collect();
        assert_eq!(steps[0], Some(Step::Mkdir(path_of("C:/n/非同步"))));
        assert_eq!(
            steps[2],
            Some(Step::Move { from: path_of("C:/n/b.md"), to: path_of("C:/n/閉包.md"), rename: true })
        );
        assert!(parsed.steps[4].0.as_ref().unwrap_err().contains("copy"));
        assert!(parsed.steps[5].0.is_err());
        // The move into the new folder needs the folder.
        assert_eq!(needs(&steps)[1], [0]);
        assert!(needs(&steps)[2].is_empty());
        assert!(parse("不是 JSON").is_err());
    }
}
