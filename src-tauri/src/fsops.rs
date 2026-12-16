//! File access: scope checks, reading, and atomic writes with conflict detection.

use crate::models::{AppError, AppResult, FileData, WriteResult};
use std::collections::HashSet;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub fn is_markdown(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
        .unwrap_or(false)
}

/// Canonical form of a path. A file that does not exist yet (or was deleted)
/// is resolved through its parent directory.
pub fn canonical(path: &Path) -> Option<PathBuf> {
    if let Ok(p) = path.canonicalize() {
        return Some(p);
    }
    let parent = path.parent()?.canonicalize().ok()?;
    Some(parent.join(path.file_name()?))
}

/// A path may be read or written only if it is a Markdown file that lies under
/// one of the workspace folders, or was opened explicitly by the user.
pub fn check_allowed(path: &Path, roots: &[String], extra: &HashSet<PathBuf>) -> AppResult<PathBuf> {
    if !is_markdown(path) {
        return Err(AppError::forbidden("只能開啟 Markdown 檔案"));
    }
    let canon = canonical(path).ok_or_else(|| AppError::not_found("找不到檔案所在的資料夾"))?;
    if extra.contains(&canon) {
        return Ok(canon);
    }
    let inside = roots
        .iter()
        .filter_map(|r| Path::new(r).canonicalize().ok())
        .any(|root| canon.starts_with(&root));
    if inside {
        Ok(canon)
    } else {
        Err(AppError::forbidden("檔案不在任何 workspace 資料夾內"))
    }
}

/// A folder or file that exists and lies in (or is) one of the workspace
/// folders: the only places DriftMD shows in the system's file manager.
pub fn check_inside(path: &Path, roots: &[String]) -> AppResult<PathBuf> {
    let canon = path
        .canonicalize()
        .map_err(|_| AppError::not_found("找不到這個位置"))?;
    let inside = roots
        .iter()
        .filter_map(|r| Path::new(r).canonicalize().ok())
        .any(|root| canon.starts_with(&root));
    if inside {
        Ok(canon)
    } else {
        Err(AppError::forbidden("這個位置不在任何 workspace 資料夾內"))
    }
}

fn mtime_ms(path: &Path) -> std::io::Result<u64> {
    let modified = std::fs::metadata(path)?.modified()?;
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0))
}

pub fn read_file(path: &Path) -> AppResult<FileData> {
    let bytes = std::fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            AppError::not_found("檔案不存在")
        } else {
            AppError::io(e)
        }
    })?;
    let content =
        String::from_utf8(bytes).map_err(|_| AppError::invalid("檔案不是 UTF-8 編碼，無法開啟"))?;
    let mtime = mtime_ms(path).map_err(AppError::io)?;
    Ok(FileData { content, mtime })
}

/// Write to a temporary sibling and rename it over the target, so a crash
/// mid-write never leaves a truncated file.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> AppResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let name = path
        .file_name()
        .ok_or_else(|| AppError::invalid("無效的路徑"))?
        .to_string_lossy();
    let tmp = dir.join(format!(".{name}.driftmd-tmp"));
    let result = (|| -> std::io::Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result.map_err(AppError::io)
}

/// `expected_mtime` is the modification time the caller last saw. If the file
/// on disk is newer or older than that, someone else changed it: refuse.
/// `None` forces the write. A file that no longer exists is recreated.
pub fn write_file(path: &Path, content: &str, expected_mtime: Option<u64>) -> AppResult<WriteResult> {
    if let Some(expected) = expected_mtime {
        if let Ok(current) = mtime_ms(path) {
            if current != expected {
                return Err(AppError::conflict("檔案已被其他程式修改"));
            }
        }
    }
    atomic_write(path, content.as_bytes())?;
    let mtime = mtime_ms(path).map_err(AppError::io)?;
    Ok(WriteResult { mtime })
}

/// File name for a new document: the trimmed name with `.md` added unless it
/// already has a Markdown extension. Names that could escape the folder or
/// that Windows cannot store are refused.
pub fn new_file_name(name: &str) -> AppResult<String> {
    let name = valid_name(name)?;
    Ok(if is_markdown(Path::new(name)) {
        name.to_string()
    } else {
        format!("{name}.md")
    })
}

/// File name for renaming `old_name`: a name typed without a Markdown
/// extension keeps the extension the file already has.
pub fn renamed_file_name(old_name: &str, name: &str) -> AppResult<String> {
    let name = valid_name(name)?;
    if is_markdown(Path::new(name)) {
        return Ok(name.to_string());
    }
    let ext = Path::new(old_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("md");
    Ok(format!("{name}.{ext}"))
}

/// Rename a document within its folder; returns the new path. Another file is
/// never overwritten (changing only the letter case of the name is allowed).
pub fn rename_file(path: &Path, name: &str) -> AppResult<PathBuf> {
    let old_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let new_name = renamed_file_name(old_name, name)?;
    let target = path.with_file_name(&new_name);
    if new_name == old_name {
        return Ok(target);
    }
    if !path.is_file() {
        return Err(AppError::not_found("檔案不存在"));
    }
    let case_only = new_name.to_lowercase() == old_name.to_lowercase();
    if !case_only && target.exists() {
        return Err(AppError::invalid(format!("「{new_name}」已經存在")));
    }
    std::fs::rename(path, &target).map_err(AppError::io)?;
    Ok(target)
}

/// Move a document to the system's recycle bin.
pub fn delete_file(path: &Path) -> AppResult<()> {
    if !path.is_file() {
        return Err(AppError::not_found("檔案不存在"));
    }
    trash::delete(path).map_err(|e| AppError::new("io", format!("無法刪除：{e}")))
}

/// A folder that lies inside one of the workspace folders without being one
/// of them: the only folders DriftMD renames or deletes.
fn check_subfolder(path: &Path, roots: &[String]) -> AppResult<PathBuf> {
    let canon = path
        .canonicalize()
        .map_err(|_| AppError::not_found("找不到資料夾"))?;
    if !canon.is_dir() {
        return Err(AppError::invalid("這不是資料夾"));
    }
    let roots: Vec<PathBuf> = roots
        .iter()
        .filter_map(|r| Path::new(r).canonicalize().ok())
        .collect();
    if roots.contains(&canon) {
        return Err(AppError::forbidden("加入 workspace 的資料夾本身不能在這裡改名或刪除"));
    }
    if !roots.iter().any(|root| canon.starts_with(root)) {
        return Err(AppError::forbidden("資料夾不在任何 workspace 資料夾內"));
    }
    Ok(canon)
}

/// Rename a folder inside a workspace folder; returns its new path. Nothing
/// that already exists is overwritten (changing only the letter case of the
/// name is allowed).
pub fn rename_folder(path: &Path, name: &str, roots: &[String]) -> AppResult<PathBuf> {
    let name = valid_name(name)?;
    check_subfolder(path, roots)?;
    let old_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::invalid("無效的路徑"))?;
    let target = path.with_file_name(name);
    if name == old_name {
        return Ok(target);
    }
    let case_only = name.to_lowercase() == old_name.to_lowercase();
    if !case_only && target.exists() {
        return Err(AppError::invalid(format!("「{name}」已經存在")));
    }
    std::fs::rename(path, &target).map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            AppError::new("io", "無法改名：資料夾或其中的檔案正被其他程式使用")
        } else {
            AppError::io(e)
        }
    })?;
    Ok(target)
}

/// Move a folder inside a workspace folder, with everything in it, to the
/// system's recycle bin.
pub fn delete_folder(path: &Path, roots: &[String]) -> AppResult<()> {
    check_subfolder(path, roots)?;
    trash::delete(path).map_err(|e| AppError::new("io", format!("無法刪除：{e}")))
}

fn valid_name(name: &str) -> AppResult<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::invalid("請輸入檔名"));
    }
    if name.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c)) {
        return Err(AppError::invalid(r#"檔名不可包含 \ / : * ? " < > |"#));
    }
    if name.starts_with('.') || name.ends_with('.') {
        return Err(AppError::invalid("檔名不可以「.」開頭或結尾"));
    }
    Ok(name)
}

/// Create an empty Markdown file in `dir`, which must be a folder inside one
/// of the workspace folders. An existing file is never overwritten.
pub fn create_file(dir: &Path, name: &str, roots: &[String]) -> AppResult<PathBuf> {
    let file_name = new_file_name(name)?;
    // The result keeps the caller's spelling of the folder, so it matches the tree.
    let path = dir.join(&file_name);
    let dir = dir
        .canonicalize()
        .map_err(|_| AppError::not_found("找不到資料夾"))?;
    if !dir.is_dir() {
        return Err(AppError::invalid("這不是資料夾"));
    }
    let inside = roots
        .iter()
        .filter_map(|r| Path::new(r).canonicalize().ok())
        .any(|root| dir.starts_with(&root));
    if !inside {
        return Err(AppError::forbidden("資料夾不在任何 workspace 資料夾內"));
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(_) => Ok(path),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(AppError::invalid(format!("「{file_name}」已經存在")))
        }
        Err(e) => Err(AppError::io(e)),
    }
}

/// Create an empty folder in `dir`, which must be a folder inside one of the
/// workspace folders. An existing file or folder of that name is left alone.
pub fn create_folder(dir: &Path, name: &str, roots: &[String]) -> AppResult<PathBuf> {
    let name = valid_name(name)?;
    // The result keeps the caller's spelling of the folder, so it matches the tree.
    let path = dir.join(name);
    let dir = dir
        .canonicalize()
        .map_err(|_| AppError::not_found("找不到資料夾"))?;
    if !dir.is_dir() {
        return Err(AppError::invalid("這不是資料夾"));
    }
    let inside = roots
        .iter()
        .filter_map(|r| Path::new(r).canonicalize().ok())
        .any(|root| dir.starts_with(&root));
    if !inside {
        return Err(AppError::forbidden("資料夾不在任何 workspace 資料夾內"));
    }
    match std::fs::create_dir(&path) {
        Ok(()) => Ok(path),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err(AppError::invalid(format!("「{name}」已經存在")))
        }
        Err(e) => Err(AppError::io(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_folder_makes_an_empty_folder_inside_the_workspace_only() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("taken.md"), "x").unwrap();
        let roots = vec![root.to_string_lossy().to_string()];

        let made = create_folder(&root, "  專案 ", &roots).unwrap();
        assert_eq!(made, root.join("專案"));
        assert!(made.is_dir());
        assert!(std::fs::read_dir(&made).unwrap().next().is_none());
        // Inside a folder that was just made, too.
        assert!(create_folder(&made, "sub", &roots).unwrap().is_dir());

        assert_eq!(create_folder(&root, "專案", &roots).unwrap_err().kind, "invalid");
        assert_eq!(create_folder(&root, "taken.md", &roots).unwrap_err().kind, "invalid");
        assert_eq!(std::fs::read_to_string(root.join("taken.md")).unwrap(), "x");
        for bad in ["", "  ", "a/b", "..", ".hidden", "x:y"] {
            assert_eq!(create_folder(&root, bad, &roots).unwrap_err().kind, "invalid", "{bad:?}");
        }
        assert_eq!(create_folder(dir.path(), "out", &roots).unwrap_err().kind, "forbidden");
        assert!(!dir.path().join("out").exists());
        assert_eq!(create_folder(&root.join("gone"), "x", &roots).unwrap_err().kind, "not_found");
    }

    #[test]
    fn folders_inside_the_workspace_can_be_renamed_but_never_over_something() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        let sub = root.join("未分類");
        std::fs::create_dir_all(sub.join("deep")).unwrap();
        std::fs::write(sub.join("a.md"), "a").unwrap();
        std::fs::create_dir(root.join("taken")).unwrap();
        std::fs::write(root.join("file.md"), "x").unwrap();
        std::fs::create_dir(dir.path().join("outside")).unwrap();
        let roots = vec![root.to_string_lossy().to_string()];

        let renamed = rename_folder(&sub, " 型別系統 ", &roots).unwrap();
        assert_eq!(renamed, root.join("型別系統"));
        assert_eq!(std::fs::read_to_string(renamed.join("a.md")).unwrap(), "a");
        assert!(renamed.join("deep").is_dir() && !sub.exists());

        assert_eq!(rename_folder(&renamed, "taken", &roots).unwrap_err().kind, "invalid");
        assert_eq!(rename_folder(&renamed, "file.md", &roots).unwrap_err().kind, "invalid");
        assert!(renamed.is_dir());
        // Only the letter case.
        assert_eq!(rename_folder(&root.join("taken"), "TAKEN", &roots).unwrap(), root.join("TAKEN"));
        for bad in ["", "a/b", "..", "x:y"] {
            assert_eq!(rename_folder(&renamed, bad, &roots).unwrap_err().kind, "invalid", "{bad:?}");
        }
        assert_eq!(rename_folder(&root, "other", &roots).unwrap_err().kind, "forbidden");
        assert_eq!(rename_folder(&dir.path().join("outside"), "x", &roots).unwrap_err().kind, "forbidden");
        assert_eq!(rename_folder(&root.join("file.md"), "x", &roots).unwrap_err().kind, "invalid");
        assert_eq!(rename_folder(&root.join("gone"), "x", &roots).unwrap_err().kind, "not_found");
    }

    #[test]
    fn the_workspace_folders_themselves_are_never_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir_all(&root).unwrap();
        let roots = vec![root.to_string_lossy().to_string()];
        assert_eq!(delete_folder(&root, &roots).unwrap_err().kind, "forbidden");
        assert_eq!(delete_folder(dir.path(), &roots).unwrap_err().kind, "forbidden");
        assert!(root.is_dir());
    }

    #[test]
    fn only_places_in_a_workspace_folder_can_be_shown() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        let sub = root.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("a.md"), "x").unwrap();
        std::fs::write(dir.path().join("outside.md"), "x").unwrap();
        let roots = vec![root.to_string_lossy().to_string()];
        assert!(check_inside(&root, &roots).is_ok());
        assert!(check_inside(&sub, &roots).is_ok());
        assert!(check_inside(&sub.join("a.md"), &roots).is_ok());
        assert!(check_inside(dir.path(), &roots).is_err());
        assert!(check_inside(&dir.path().join("outside.md"), &roots).is_err());
        assert!(check_inside(&sub.join("..").join("..").join("outside.md"), &roots).is_err());
        assert!(check_inside(&root.join("gone"), &roots).is_err());
        assert!(check_inside(&root, &[]).is_err());
    }

    #[test]
    fn new_file_names_get_an_extension_and_are_validated() {
        assert_eq!(new_file_name("  筆記 ").unwrap(), "筆記.md");
        assert_eq!(new_file_name("a.md").unwrap(), "a.md");
        assert_eq!(new_file_name("a.MARKDOWN").unwrap(), "a.MARKDOWN");
        assert_eq!(new_file_name("v1.2").unwrap(), "v1.2.md");
        for bad in ["", "   ", "a/b", r"..\x", "a:b", "what?", ".hidden", "x."] {
            assert_eq!(new_file_name(bad).unwrap_err().kind, "invalid", "{bad}");
        }
    }

    #[test]
    fn create_file_makes_an_empty_file_and_never_overwrites() {
        let root = tempfile::tempdir().unwrap();
        let sub = root.path().join("sub");
        std::fs::create_dir(&sub).unwrap();
        let roots = vec![root.path().to_string_lossy().to_string()];

        let p = create_file(&sub, "note", &roots).unwrap();
        assert_eq!(p, sub.join("note.md"));
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "");

        std::fs::write(&p, "keep me").unwrap();
        assert_eq!(create_file(&sub, "note.md", &roots).unwrap_err().kind, "invalid");
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "keep me");
    }

    #[test]
    fn rename_keeps_the_extension_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.markdown");
        let b = dir.path().join("b.md");
        std::fs::write(&a, "A").unwrap();
        std::fs::write(&b, "B").unwrap();

        assert_eq!(rename_file(&a, "b.md").unwrap_err().kind, "invalid");
        assert_eq!(rename_file(&a, "x/y").unwrap_err().kind, "invalid");
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "A");
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "B");

        let c = rename_file(&a, " 新名字 ").unwrap();
        assert_eq!(c, dir.path().join("新名字.markdown"));
        assert!(!a.exists());
        assert_eq!(std::fs::read_to_string(&c).unwrap(), "A");

        // same name: nothing to do; letter case only: allowed
        assert_eq!(rename_file(&b, "b").unwrap(), b);
        let upper = rename_file(&b, "B").unwrap();
        assert_eq!(upper.file_name().unwrap(), "B.md");
        assert_eq!(std::fs::read_to_string(&upper).unwrap(), "B");
        let names: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(names.contains(&"B.md".to_string()), "{names:?}");

        assert_eq!(rename_file(&dir.path().join("gone.md"), "z").unwrap_err().kind, "not_found");
    }

    #[test]
    fn deleting_a_missing_file_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(delete_file(&dir.path().join("gone.md")).unwrap_err().kind, "not_found");
    }

    #[test]
    fn create_file_is_limited_to_workspace_folders() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let roots = vec![root.path().to_string_lossy().to_string()];
        assert_eq!(create_file(other.path(), "x", &roots).unwrap_err().kind, "forbidden");
        assert_eq!(create_file(&root.path().join("nope"), "x", &roots).unwrap_err().kind, "not_found");
        assert!(std::fs::read_dir(other.path()).unwrap().next().is_none());
    }

    #[test]
    fn markdown_extension_is_case_insensitive() {
        assert!(is_markdown(Path::new("a.md")));
        assert!(is_markdown(Path::new("a.MD")));
        assert!(is_markdown(Path::new("a.markdown")));
        assert!(!is_markdown(Path::new("a.txt")));
        assert!(!is_markdown(Path::new("md")));
    }

    #[test]
    fn write_then_read_round_trip_and_no_temp_left() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        let w = write_file(&p, "# hi\n", None).unwrap();
        let r = read_file(&p).unwrap();
        assert_eq!(r.content, "# hi\n");
        assert_eq!(r.mtime, w.mtime);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn stale_mtime_is_a_conflict_and_leaves_file_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        let w = write_file(&p, "one", None).unwrap();
        let err = write_file(&p, "two", Some(w.mtime + 1)).unwrap_err();
        assert_eq!(err.kind, "conflict");
        assert_eq!(read_file(&p).unwrap().content, "one");
        write_file(&p, "three", Some(w.mtime)).unwrap();
        assert_eq!(read_file(&p).unwrap().content, "three");
    }

    #[test]
    fn deleted_file_is_recreated() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        let w = write_file(&p, "one", None).unwrap();
        std::fs::remove_file(&p).unwrap();
        write_file(&p, "two", Some(w.mtime)).unwrap();
        assert_eq!(read_file(&p).unwrap().content, "two");
    }

    #[test]
    fn non_utf8_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.md");
        std::fs::write(&p, [0xff, 0xfe, 0x00]).unwrap();
        assert_eq!(read_file(&p).unwrap_err().kind, "invalid");
        assert_eq!(read_file(&dir.path().join("x.md")).unwrap_err().kind, "not_found");
    }

    #[test]
    fn scope_check() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("sub")).unwrap();
        let inside = root.path().join("sub").join("a.md");
        std::fs::write(&inside, "x").unwrap();
        let outside = other.path().join("b.md");
        std::fs::write(&outside, "x").unwrap();
        let roots = vec![root.path().to_string_lossy().to_string()];
        let mut extra = HashSet::new();

        assert!(check_allowed(&inside, &roots, &extra).is_ok());
        // not yet existing file inside a root is fine
        assert!(check_allowed(&root.path().join("new.md"), &roots, &extra).is_ok());
        assert_eq!(check_allowed(&outside, &roots, &extra).unwrap_err().kind, "forbidden");
        // traversal out of the root is resolved before checking
        let sneaky = root.path().join("sub").join("..").join("..").join(
            other.path().file_name().unwrap(),
        ).join("b.md");
        assert!(check_allowed(&sneaky, &roots, &extra).is_err());
        // non-markdown inside root
        std::fs::write(root.path().join("a.txt"), "x").unwrap();
        assert_eq!(
            check_allowed(&root.path().join("a.txt"), &roots, &extra).unwrap_err().kind,
            "forbidden"
        );
        // explicitly opened file
        extra.insert(canonical(&outside).unwrap());
        assert!(check_allowed(&outside, &roots, &extra).is_ok());
    }
}
