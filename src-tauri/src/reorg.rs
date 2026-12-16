//! Changes to the structure of a workspace: making folders, moving, renaming
//! and deleting documents and folders. Every change keeps the links that
//! point at what moved working, and in a learning topic the concept names in
//! the notes' properties too; the last change can be taken back.
//!
//! A rename in the tree is a change of one step; a reorganization plan from
//! the agent is a change of many, applied in order, with links updated once.

use crate::fsops::{atomic_write, is_markdown, valid_name};
use crate::models::{AppError, AppResult};
use crate::relink::{self, is_inside, links_into, moved_path, same_path};
use crate::topic::{self, CONCEPTS, FOLDERS, MAP_FILE};
use serde::Serialize;
use std::path::{Component, Path, PathBuf};

/// One operation of a change.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Mkdir(PathBuf),
    /// To another place; `rename` when it is meant to stay in its folder.
    Move { from: PathBuf, to: PathBuf, rename: bool },
    Delete(PathBuf),
}

/// Where a change may reach: the workspace's folders, and its learning
/// topic's folder if it has one.
#[derive(Clone, Debug, Default)]
pub struct Scope {
    pub roots: Vec<String>,
    pub topic: Option<PathBuf>,
}

impl Scope {
    fn concepts(&self) -> Option<PathBuf> {
        self.topic.as_ref().map(|t| t.join(CONCEPTS))
    }

    /// Inside one of the workspace folders without being one of them.
    fn holds(&self, path: &Path) -> bool {
        self.roots
            .iter()
            .any(|r| is_inside(path, Path::new(r)) && !same_path(path, Path::new(r)))
    }

    fn is_root(&self, path: &Path) -> bool {
        self.roots.iter().any(|r| same_path(path, Path::new(r)))
    }
}

struct Doc {
    path: PathBuf,
    text: String,
    original: String,
    links: usize,
    names: usize,
    /// Written back exactly as it was before the change being taken back.
    restore: Option<String>,
}

/// Every document of the workspace, held in memory while a change is worked
/// out, so each is written at most once at the end.
struct Docs(Vec<Doc>);

impl Docs {
    fn load(roots: &[String]) -> Self {
        Docs(
            relink::markdown_under(roots)
                .into_iter()
                .filter_map(|path| {
                    let text = String::from_utf8(std::fs::read(&path).ok()?).ok()?;
                    Some(Doc { path, original: text.clone(), text, links: 0, names: 0, restore: None })
                })
                .collect(),
        )
    }

    /// Documents inside `from` take their new place; the links of every other
    /// document that is not being restored follow.
    fn moved(&mut self, from: &Path, to: &Path, roots: &[String]) {
        for doc in &mut self.0 {
            let before = doc.path.clone();
            if let Some(path) = moved_path(&doc.path, from, to) {
                doc.path = path;
            }
            if doc.restore.is_some() {
                continue;
            }
            if let Some((text, n)) = relink::relink_counted(&doc.text, &before, &doc.path, from, to, roots) {
                doc.text = text;
                doc.links += n;
            }
        }
    }

    fn rename_concept(&mut self, topic: &Path, old: &str, new: &str) {
        for doc in &mut self.0 {
            if doc.restore.is_some() || !is_inside(&doc.path, topic) {
                continue;
            }
            if let Some((text, n)) = topic::rename_concept_text(&doc.text, old, new) {
                doc.text = text;
                doc.names += n;
            }
        }
    }

    fn deleted(&mut self, path: &Path) {
        self.0.retain(|d| !is_inside(&d.path, path));
    }

    /// Documents outside `target` that link to it or into it.
    fn linking_into(&self, target: &Path) -> Vec<PathBuf> {
        self.0
            .iter()
            .filter(|d| !is_inside(&d.path, target) && links_into(&d.text, &d.path, target) > 0)
            .map(|d| d.path.clone())
            .collect()
    }

    /// Write every document that changed. Returns what was written and what
    /// could not be.
    fn write(self) -> (Vec<Written>, Vec<PathBuf>) {
        let mut written = Vec::new();
        let mut failed = Vec::new();
        for doc in self.0 {
            let text = doc.restore.unwrap_or(doc.text);
            if text == doc.original {
                continue;
            }
            match atomic_write(&doc.path, text.as_bytes()) {
                Ok(()) => written.push(Written {
                    path: doc.path,
                    before: doc.original,
                    after: text,
                    links: doc.links,
                    names: doc.names,
                }),
                Err(_) => failed.push(doc.path),
            }
        }
        (written, failed)
    }
}

struct Written {
    path: PathBuf,
    before: String,
    after: String,
    links: usize,
    names: usize,
}

/// The file system, or a stand-in that only pretends, for previews.
trait Disk {
    /// Some(true) for a folder, Some(false) for a file, None when nothing is there.
    fn kind(&self, path: &Path) -> Option<bool>;
    fn mkdir(&mut self, path: &Path) -> AppResult<()>;
    fn rename(&mut self, from: &Path, to: &Path) -> AppResult<()>;
    fn trash(&mut self, path: &Path) -> AppResult<()>;
}

fn real_kind(path: &Path) -> Option<bool> {
    std::fs::metadata(path).ok().map(|m| m.is_dir())
}

struct RealDisk;

impl Disk for RealDisk {
    fn kind(&self, path: &Path) -> Option<bool> {
        real_kind(path)
    }
    fn mkdir(&mut self, path: &Path) -> AppResult<()> {
        std::fs::create_dir(path).map_err(AppError::io)
    }
    fn rename(&mut self, from: &Path, to: &Path) -> AppResult<()> {
        std::fs::rename(from, to).map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied {
                AppError::new("io", "正被其他程式使用")
            } else {
                AppError::io(e)
            }
        })
    }
    fn trash(&mut self, path: &Path) -> AppResult<()> {
        trash::delete(path).map_err(|e| AppError::new("io", format!("無法刪除：{e}")))
    }
}

enum Overlay {
    Added(PathBuf),
    Removed(PathBuf),
    Moved(PathBuf, PathBuf),
}

/// The file system as it would be after the steps so far, without touching it.
#[derive(Default)]
struct DryDisk(Vec<Overlay>);

impl Disk for DryDisk {
    fn kind(&self, path: &Path) -> Option<bool> {
        let mut path = path.to_path_buf();
        for change in self.0.iter().rev() {
            match change {
                Overlay::Added(a) if same_path(&path, a) => return Some(true),
                Overlay::Removed(r) if is_inside(&path, r) => return None,
                Overlay::Moved(from, to) => {
                    if let Some(back) = moved_path(&path, to, from) {
                        path = back;
                    } else if is_inside(&path, from) {
                        return None;
                    }
                }
                _ => {}
            }
        }
        real_kind(&path)
    }
    fn mkdir(&mut self, path: &Path) -> AppResult<()> {
        self.0.push(Overlay::Added(path.to_path_buf()));
        Ok(())
    }
    fn rename(&mut self, from: &Path, to: &Path) -> AppResult<()> {
        self.0.push(Overlay::Moved(from.to_path_buf(), to.to_path_buf()));
        Ok(())
    }
    fn trash(&mut self, path: &Path) -> AppResult<()> {
        self.0.push(Overlay::Removed(path.to_path_buf()));
        Ok(())
    }
}

fn stem(path: &Path) -> String {
    path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// An absolute path without `.` or `..` in it.
fn plain_absolute(path: &Path) -> bool {
    path.is_absolute() && !path.components().any(|c| matches!(c, Component::CurDir | Component::ParentDir))
}

/// Why `step` cannot be done now, or None when it can.
fn problem(step: &Step, disk: &dyn Disk, scope: &Scope, docs: &Docs) -> Option<String> {
    let outside = |p: &Path| {
        if !plain_absolute(p) {
            Some(format!("「{}」不是完整的路徑", p.display()))
        } else if scope.is_root(p) {
            Some("加入 workspace 的資料夾本身不能建立、搬移、改名或刪除".to_string())
        } else if !scope.holds(p) {
            Some(format!("「{}」不在這個 workspace 的資料夾內", p.display()))
        } else {
            None
        }
    };
    let parent_ok = |p: &Path| p.parent().is_some_and(|d| disk.kind(d) == Some(true));
    match step {
        Step::Mkdir(path) => outside(path)
            .or_else(|| valid_name(&name_of(path)).err().map(|e| e.message))
            .or_else(|| (!parent_ok(path)).then(|| "所在的資料夾不存在".to_string()))
            .or_else(|| disk.kind(path).map(|_| "已經有同名的資料夾或檔案".to_string())),
        Step::Delete(path) => outside(path).or_else(|| disk.kind(path).is_none().then(|| "找不到要刪除的項目".to_string())),
        Step::Move { from, to, rename } => {
            if let Some(p) = outside(from).or_else(|| outside(to)) {
                return Some(p);
            }
            let Some(is_dir) = disk.kind(from) else {
                return Some("找不到要搬移的項目".to_string());
            };
            if *rename && !same_path(from.parent()?, to.parent()?) {
                return Some("改名不能換到別的資料夾，請改用搬移".to_string());
            }
            if from == to {
                return Some("位置與名稱都沒有改變".to_string());
            }
            if !same_path(from, to) && is_inside(to, from) {
                return Some("不能搬進自己裡面".to_string());
            }
            if let Err(e) = valid_name(&name_of(to)) {
                return Some(e.message);
            }
            if !is_dir && is_markdown(from) != is_markdown(to) {
                return Some("Markdown 文件要保留 .md 副檔名".to_string());
            }
            if !parent_ok(to) {
                return Some("要搬去的資料夾不存在".to_string());
            }
            if !same_path(from, to) && disk.kind(to).is_some() {
                return Some(format!("「{}」已經存在，不會覆蓋", name_of(to)));
            }
            concept_clash(from, to, scope, docs)
        }
    }
}

/// A concept note may not take the name of another concept of the topic:
/// notes refer to concepts by name.
fn concept_clash(from: &Path, to: &Path, scope: &Scope, docs: &Docs) -> Option<String> {
    let concepts = scope.concepts()?;
    for doc in &docs.0 {
        let Some(new) = moved_path(&doc.path, from, to) else {
            continue;
        };
        if !is_inside(&new, &concepts) {
            continue;
        }
        let name = stem(&new).to_lowercase();
        let taken = docs.0.iter().any(|other| {
            !is_inside(&other.path, from) && is_inside(&other.path, &concepts) && stem(&other.path).to_lowercase() == name
        });
        if taken {
            return Some(format!("主題中已經有名為「{}」的概念，概念名稱不能重複", stem(&new)));
        }
    }
    None
}

/// A move that changed a concept's name: the old and the new name.
fn concept_rename(from: &Path, to: &Path, was_dir: bool, scope: &Scope) -> Option<(String, String)> {
    let concepts = scope.concepts()?;
    if was_dir || !is_markdown(from) || !is_inside(from, &concepts) || !is_inside(to, &concepts) {
        return None;
    }
    let (old, new) = (stem(from), stem(to));
    (old.to_lowercase() != new.to_lowercase()).then_some((old, new))
}

/// A move done as part of a change, kept for taking it back.
#[derive(Clone, Debug)]
pub struct MoveRecord {
    pub from: PathBuf,
    pub to: PathBuf,
    concept: Option<(String, String)>,
}

/// What is needed to take a change back.
#[derive(Clone, Debug)]
pub struct Change {
    pub id: u64,
    scope: Scope,
    moves: Vec<MoveRecord>,
    created: Vec<PathBuf>,
    /// Documents written by the change: where they are now, before and after.
    edits: Vec<(PathBuf, String, String)>,
}

/// A document whose links or concept names were updated.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Updated {
    pub path: String,
    pub links: usize,
    pub names: usize,
}

/// What applying steps did.
#[derive(Debug, Default)]
pub struct Applied {
    pub done: Vec<usize>,
    pub skipped: Vec<(usize, String)>,
    pub moves: Vec<(PathBuf, PathBuf)>,
    pub deleted: Vec<PathBuf>,
    pub updated: Vec<Updated>,
    pub failed: Vec<PathBuf>,
    pub change: Option<Change>,
}

fn new_id() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(1)
}

fn updated_list(written: &[Written]) -> Vec<Updated> {
    written
        .iter()
        .map(|w| Updated { path: w.path.to_string_lossy().to_string(), links: w.links, names: w.names })
        .collect()
}

/// Apply `steps` in order. A step that cannot be done is skipped, with the
/// reason, and the others go on; nothing is ever overwritten.
pub fn apply(steps: &[Step], scope: &Scope) -> Applied {
    let mut disk = RealDisk;
    let mut docs = Docs::load(&scope.roots);
    let mut out = Applied::default();
    let mut moves = Vec::new();
    let mut created = Vec::new();
    for (i, step) in steps.iter().enumerate() {
        if let Some(reason) = problem(step, &disk, scope, &docs) {
            out.skipped.push((i, reason));
            continue;
        }
        let result = match step {
            Step::Mkdir(path) => disk.mkdir(path).map(|()| created.push(path.clone())),
            Step::Delete(path) => disk.trash(path).map(|()| {
                docs.deleted(path);
                out.deleted.push(path.clone());
            }),
            Step::Move { from, to, .. } => {
                let was_dir = disk.kind(from) == Some(true);
                disk.rename(from, to).map(|()| {
                    docs.moved(from, to, &scope.roots);
                    let concept = concept_rename(from, to, was_dir, scope);
                    if let (Some((old, new)), Some(topic)) = (&concept, &scope.topic) {
                        docs.rename_concept(topic, old, new);
                    }
                    out.moves.push((from.clone(), to.clone()));
                    moves.push(MoveRecord { from: from.clone(), to: to.clone(), concept });
                })
            }
        };
        match result {
            Ok(()) => out.done.push(i),
            Err(e) => out.skipped.push((i, e.message)),
        }
    }
    let (written, failed) = docs.write();
    out.updated = updated_list(&written);
    out.failed = failed;
    if !moves.is_empty() || !created.is_empty() {
        out.change = Some(Change {
            id: new_id(),
            scope: scope.clone(),
            moves,
            created,
            edits: written.into_iter().map(|w| (w.path, w.before, w.after)).collect(),
        });
    }
    out
}

/// What applying `selected` steps would do, worked out without changing
/// anything: why a step could not be done, how many documents would have
/// their links updated, and which documents link to what would be deleted.
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    /// For each step: why it cannot be done, or null.
    pub problems: Vec<Option<String>>,
    pub updated: Vec<Updated>,
    /// For each delete step (by index): documents whose links to it would break.
    pub broken: Vec<(usize, Vec<String>)>,
}

pub fn preview(steps: &[Step], selected: &[bool], scope: &Scope) -> Preview {
    let mut disk = DryDisk::default();
    let mut docs = Docs::load(&scope.roots);
    let mut out = Preview { problems: vec![None; steps.len()], ..Preview::default() };
    for (i, step) in steps.iter().enumerate() {
        if let Some(reason) = problem(step, &disk, scope, &docs) {
            out.problems[i] = Some(reason);
            continue;
        }
        if !selected.get(i).copied().unwrap_or(false) {
            continue;
        }
        match step {
            Step::Mkdir(path) => {
                let _ = disk.mkdir(path);
            }
            Step::Delete(path) => {
                let linking = docs.linking_into(path);
                if !linking.is_empty() {
                    out.broken.push((i, linking.iter().map(|p| p.to_string_lossy().to_string()).collect()));
                }
                docs.deleted(path);
                let _ = disk.trash(path);
            }
            Step::Move { from, to, .. } => {
                let was_dir = disk.kind(from) == Some(true);
                docs.moved(from, to, &scope.roots);
                if let (Some((old, new)), Some(topic)) = (concept_rename(from, to, was_dir, scope), &scope.topic) {
                    docs.rename_concept(topic, &old, &new);
                }
                let _ = disk.rename(from, to);
            }
        }
    }
    out.updated = docs
        .0
        .iter()
        .filter(|d| d.text != d.original)
        .map(|d| Updated { path: d.path.to_string_lossy().to_string(), links: d.links, names: d.names })
        .collect();
    out
}

/// What taking a change back did.
#[derive(Debug, Default)]
pub struct Undone {
    /// Moves made to put things back, in order: from where, to where.
    pub moves: Vec<(PathBuf, PathBuf)>,
    pub updated: Vec<Updated>,
    pub failed: Vec<PathBuf>,
    /// What could not be put back, and why.
    pub problems: Vec<String>,
}

/// Take `change` back: what moved goes back, folders it made are removed, and
/// documents it wrote get their earlier text again. A document edited since
/// keeps those edits; only the links and names the change rewrote are turned
/// back in it.
pub fn undo(change: &Change) -> Undone {
    let scope = &change.scope;
    let mut docs = Docs::load(&scope.roots);
    for (path, before, after) in &change.edits {
        if let Some(doc) = docs.0.iter_mut().find(|d| same_path(&d.path, path)) {
            if &doc.text == after {
                doc.restore = Some(before.clone());
            }
        }
    }
    let mut out = Undone::default();
    for record in change.moves.iter().rev() {
        let (from, to) = (&record.to, &record.from);
        if real_kind(from).is_none() {
            out.problems.push(format!("「{}」已經不在，無法移回", name_of(from)));
            continue;
        }
        if !same_path(from, to) && real_kind(to).is_some() {
            out.problems.push(format!("「{}」的原位置已經有同名的項目，沒有移回", name_of(from)));
            continue;
        }
        if let Err(e) = RealDisk.rename(from, to) {
            out.problems.push(format!("無法把「{}」移回：{}", name_of(from), e.message));
            continue;
        }
        docs.moved(from, to, &scope.roots);
        if let (Some((old, new)), Some(topic)) = (&record.concept, &scope.topic) {
            docs.rename_concept(topic, new, old);
        }
        out.moves.push((from.clone(), to.clone()));
    }
    for dir in change.created.iter().rev() {
        if std::fs::remove_dir(dir).is_err() && dir.exists() {
            out.problems.push(format!("資料夾「{}」裡還有東西，保留下來", name_of(dir)));
        }
    }
    let (written, failed) = docs.write();
    out.updated = updated_list(&written);
    out.failed = failed;
    out
}

/// What deleting a folder would affect beyond its Markdown documents.
#[derive(Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FolderReport {
    pub documents: usize,
    /// Files in it that are not Markdown (pictures, PDFs and so on).
    pub others: usize,
    /// Documents outside the folder that link into it.
    pub incoming: Vec<String>,
}

fn count_files(dir: &Path, report: &mut FolderReport) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            count_files(&entry.path(), report);
        } else if is_markdown(&entry.path()) {
            report.documents += 1;
        } else {
            report.others += 1;
        }
    }
}

pub fn folder_report(dir: &Path, roots: &[String]) -> FolderReport {
    let mut report = FolderReport::default();
    count_files(dir, &mut report);
    report.incoming = Docs::load(roots)
        .linking_into(dir)
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    report
}

/// Whether a step changes the fixed layout of the learning topic: its map,
/// its four folders, or a concept note leaving the concepts folder.
pub fn touches_topic_layout(step: &Step, scope: &Scope) -> bool {
    let Some(topic) = &scope.topic else {
        return false;
    };
    let fixed = |p: &Path| {
        same_path(p, &topic.join(MAP_FILE)) || FOLDERS.iter().any(|f| same_path(p, &topic.join(f)))
    };
    match step {
        Step::Mkdir(_) => false,
        Step::Delete(path) => fixed(path) || is_inside(topic, path),
        Step::Move { from, to, .. } => {
            let concepts = topic.join(CONCEPTS);
            fixed(from) || is_inside(topic, from) || (is_inside(from, &concepts) && !is_inside(to, &concepts))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        _dir: tempfile::TempDir,
        root: PathBuf,
        scope: Scope,
    }

    fn fixture(files: &[(&str, &str)]) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        for (name, text) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            if name.ends_with('/') {
                std::fs::create_dir_all(&path).unwrap();
            } else {
                std::fs::write(&path, text).unwrap();
            }
        }
        std::fs::create_dir_all(&root).unwrap();
        let scope = Scope { roots: vec![root.to_string_lossy().to_string()], topic: None };
        Fixture { _dir: dir, root, scope }
    }

    fn read(f: &Fixture, name: &str) -> String {
        std::fs::read_to_string(f.root.join(name)).unwrap()
    }

    fn mv(f: &Fixture, from: &str, to: &str) -> Step {
        Step::Move { from: f.root.join(from), to: f.root.join(to), rename: false }
    }

    #[test]
    fn a_plan_moves_documents_and_updates_links_once() {
        let f = fixture(&[
            ("index.md", "- [事件](事件迴圈.md)\n- [P](Promise.md#then)\n- [其他](其他.md)\n"),
            ("事件迴圈.md", "見 [Promise](Promise.md)\n"),
            ("Promise.md", "p\n"),
            ("其他.md", "[回首頁](index.md)\n"),
        ]);
        let steps = [
            Step::Mkdir(f.root.join("非同步")),
            mv(&f, "事件迴圈.md", "非同步/事件迴圈.md"),
            mv(&f, "Promise.md", "非同步/Promise.md"),
        ];
        let seen = preview(&steps, &[true, true, true], &f.scope);
        assert!(seen.problems.iter().all(Option::is_none), "{:?}", seen.problems);
        assert_eq!(seen.updated.len(), 1);

        let applied = apply(&steps, &f.scope);
        assert_eq!(applied.done, [0, 1, 2]);
        assert!(applied.skipped.is_empty());
        assert_eq!(read(&f, "index.md"), "- [事件](非同步/事件迴圈.md)\n- [P](非同步/Promise.md#then)\n- [其他](其他.md)\n");
        // Moved together, still next to each other.
        assert_eq!(read(&f, "非同步/事件迴圈.md"), "見 [Promise](Promise.md)\n");
        let mut updated: Vec<(String, usize)> = applied
            .updated
            .iter()
            .map(|u| (name_of(Path::new(&u.path)), u.links))
            .collect();
        updated.sort();
        assert_eq!(updated, [("index.md".to_string(), 2)]);

        // Taken back: everything exactly as before, the new folder gone.
        let undone = undo(applied.change.as_ref().unwrap());
        assert!(undone.problems.is_empty(), "{:?}", undone.problems);
        assert_eq!(read(&f, "index.md"), "- [事件](事件迴圈.md)\n- [P](Promise.md#then)\n- [其他](其他.md)\n");
        assert_eq!(read(&f, "事件迴圈.md"), "見 [Promise](Promise.md)\n");
        assert!(!f.root.join("非同步").exists());
    }

    #[test]
    fn undo_restores_the_exact_text_and_keeps_later_edits() {
        let f = fixture(&[
            ("a.md", "[x](./sub/../舊/b.md)\n"),
            ("c.md", "[y](舊/b.md)\n"),
            ("舊/b.md", "b\n"),
        ]);
        let applied = apply(&[mv(&f, "舊", "新")], &f.scope);
        assert_eq!(read(&f, "a.md"), "[x](./新/b.md)\n");
        // Someone edits c.md after the rename.
        std::fs::write(f.root.join("c.md"), "[y](新/b.md)\n補充\n").unwrap();
        let undone = undo(applied.change.as_ref().unwrap());
        assert!(undone.problems.is_empty());
        // Written as it was, not as the shortest path.
        assert_eq!(read(&f, "a.md"), "[x](./sub/../舊/b.md)\n");
        assert_eq!(read(&f, "c.md"), "[y](舊/b.md)\n補充\n");
        assert_eq!(read(&f, "舊/b.md"), "b\n");
    }

    #[test]
    fn steps_that_cannot_be_done_are_skipped_and_nothing_is_overwritten() {
        let f = fixture(&[("a.md", "a\n"), ("b.md", "b\n"), ("dir/", "")]);
        let outside = f.root.parent().unwrap().join("x.md");
        let steps = [
            mv(&f, "a.md", "b.md"),
            mv(&f, "gone.md", "c.md"),
            Step::Move { from: f.root.join("a.md"), to: f.root.join("dir").join("a.md"), rename: true },
            Step::Move { from: f.root.join("a.md"), to: outside, rename: false },
            Step::Delete(f.root.clone()),
            mv(&f, "dir", "dir/inner"),
            mv(&f, "a.md", "a.txt"),
            Step::Mkdir(f.root.join("dir")),
            mv(&f, "a.md", "nowhere/a.md"),
        ];
        let applied = apply(&steps, &f.scope);
        assert!(applied.done.is_empty());
        assert_eq!(applied.skipped.len(), steps.len(), "{:?}", applied.skipped);
        assert_eq!(read(&f, "a.md"), "a\n");
        assert_eq!(read(&f, "b.md"), "b\n");
        assert!(applied.change.is_none());
    }

    #[test]
    fn a_rename_may_change_only_the_letter_case_and_needs_a_valid_name() {
        let f = fixture(&[("dir/a.md", "a\n"), ("index.md", "[a](dir/a.md)\n")]);
        let ren = |from: &str, to: &str| Step::Move { from: f.root.join(from), to: f.root.join(to), rename: true };
        let applied = apply(&[ren("dir", "DIR")], &f.scope);
        assert_eq!(applied.done, [0], "{:?}", applied.skipped);
        // Letter case does not matter to Windows: the link still works as it is.
        assert_eq!(read(&f, "index.md"), "[a](dir/a.md)\n");
        let names: Vec<String> = std::fs::read_dir(&f.root).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert!(names.contains(&"DIR".to_string()));
        for bad in ["x:y.md", ".hidden.md", "end."] {
            let refused = apply(&[ren("DIR/a.md", &format!("DIR/{bad}"))], &f.scope);
            assert_eq!(refused.skipped.len(), 1, "{bad}");
        }
    }

    #[test]
    fn a_later_step_sees_what_earlier_ones_did() {
        let f = fixture(&[("a.md", "a\n")]);
        let steps = [Step::Mkdir(f.root.join("x")), Step::Mkdir(f.root.join("x").join("y")), mv(&f, "a.md", "x/y/a.md")];
        let all = preview(&steps, &[true, true, true], &f.scope);
        assert!(all.problems.iter().all(Option::is_none), "{:?}", all.problems);
        // Without the folder, the move has nowhere to go.
        let partial = preview(&steps, &[false, true, true], &f.scope);
        assert!(partial.problems[1].is_some() && partial.problems[2].is_some());
    }

    #[test]
    fn deleting_reports_the_links_that_will_break() {
        let f = fixture(&[
            ("index.md", "[草稿](草稿/a.md)\n"),
            ("草稿/a.md", "[b](b.md)\n"),
            ("草稿/b.md", "b\n"),
            ("草稿/pic.png", "png"),
        ]);
        let report = folder_report(&f.root.join("草稿"), &f.scope.roots);
        assert_eq!((report.documents, report.others), (2, 1));
        assert_eq!(report.incoming.len(), 1);
        assert!(report.incoming[0].ends_with("index.md"));
        let seen = preview(&[Step::Delete(f.root.join("草稿"))], &[true], &f.scope);
        assert_eq!(seen.broken.len(), 1);
    }

    #[test]
    fn renaming_a_concept_renames_it_in_the_topics_properties() {
        let mut f = fixture(&[
            ("t/概念/閉包.md", "---\n成熟度: 種子\n---\n閉包\n"),
            ("t/概念/作用域.md", "---\n上層概念: 閉包\n關係:\n  - 對比: 閉包\n---\n[閉包](閉包.md)\n"),
            ("t/概念/子/函式.md", "---\n上層概念: 作用域\n---\n"),
            ("t/主題地圖.md", "- [閉包](概念/閉包.md)\n"),
            ("other.md", "---\n上層概念: 閉包\n---\n"),
        ]);
        f.scope.topic = Some(f.root.join("t"));
        let step = |to: &str| Step::Move {
            from: f.root.join("t/概念/閉包.md"),
            to: f.root.join(to),
            rename: true,
        };
        // A name another concept already has is refused, wherever it is.
        let refused = apply(&[step("t/概念/函式.md")], &f.scope);
        assert!(refused.skipped[0].1.contains("函式"), "{:?}", refused.skipped);

        let applied = apply(&[step("t/概念/Closure.md")], &f.scope);
        assert_eq!(applied.done, [0]);
        assert_eq!(
            read(&f, "t/概念/作用域.md"),
            "---\n上層概念: Closure\n關係:\n  - 對比: Closure\n---\n[閉包](Closure.md)\n"
        );
        assert_eq!(read(&f, "t/主題地圖.md"), "- [閉包](概念/Closure.md)\n");
        // Outside the topic, names are not concepts.
        assert_eq!(read(&f, "other.md"), "---\n上層概念: 閉包\n---\n");
        let scope_doc = applied.updated.iter().find(|u| u.path.ends_with("作用域.md")).unwrap();
        assert_eq!((scope_doc.links, scope_doc.names), (1, 2));

        undo(applied.change.as_ref().unwrap());
        assert_eq!(
            read(&f, "t/概念/作用域.md"),
            "---\n上層概念: 閉包\n關係:\n  - 對比: 閉包\n---\n[閉包](閉包.md)\n"
        );
        assert!(f.root.join("t/概念/閉包.md").exists());
    }

    #[test]
    fn layout_changes_of_a_topic_are_noticed() {
        let mut f = fixture(&[]);
        let t = f.root.join("t");
        f.scope.topic = Some(t.clone());
        let mv = |a: &str, b: &str| Step::Move { from: t.join(a), to: t.join(b), rename: false };
        assert!(touches_topic_layout(&mv("來源", "資料"), &f.scope));
        assert!(touches_topic_layout(&mv("概念/a.md", "來源/a.md"), &f.scope));
        assert!(touches_topic_layout(&Step::Delete(t.join("主題地圖.md")), &f.scope));
        assert!(!touches_topic_layout(&mv("概念/a.md", "概念/子/a.md"), &f.scope));
        assert!(!touches_topic_layout(&mv("來源/a.md", "來源/影片/a.md"), &f.scope));
    }
}
