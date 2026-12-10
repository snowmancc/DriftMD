//! Builds the Markdown file tree for a workspace folder.

use crate::fsops::is_markdown;
use crate::models::{NodeKind, TreeNode};
use std::path::Path;

/// Directories that never contain notes worth listing.
pub fn is_ignored_dir(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

fn is_empty_dir(dir: &Path) -> bool {
    std::fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_none())
}

fn scan_dir(dir: &Path) -> Vec<TreeNode> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut nodes = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        // Symlinks are skipped so a link cycle cannot hang the scan.
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if file_type.is_dir() {
            if is_ignored_dir(&name) {
                continue;
            }
            let children = scan_dir(&path);
            // A folder without documents is left out, unless it holds nothing
            // at all: that is one just made to put documents in.
            if !children.is_empty() || is_empty_dir(&path) {
                nodes.push(TreeNode {
                    name,
                    path: path.to_string_lossy().to_string(),
                    kind: NodeKind::Dir,
                    children,
                    missing: false,
                });
            }
        } else if file_type.is_file() && is_markdown(&path) {
            nodes.push(TreeNode {
                name,
                path: path.to_string_lossy().to_string(),
                kind: NodeKind::File,
                children: Vec::new(),
                missing: false,
            });
        }
    }
    nodes.sort_by(|a, b| {
        let dirs_first = (a.kind == NodeKind::File).cmp(&(b.kind == NodeKind::File));
        dirs_first
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    nodes
}

/// One top-level node per workspace folder. A folder that no longer exists is
/// still returned, flagged `missing`, so the user can see and remove it.
pub fn scan_root(root: &str) -> TreeNode {
    let path = Path::new(root);
    let exists = path.is_dir();
    TreeNode {
        name: display_name(path),
        path: root.to_string(),
        kind: NodeKind::Dir,
        children: if exists { scan_dir(path) } else { Vec::new() },
        missing: !exists,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn names(nodes: &[TreeNode]) -> Vec<&str> {
        nodes.iter().map(|n| n.name.as_str()).collect()
    }

    #[test]
    fn filters_prunes_and_sorts() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path();
        fs::write(r.join("b.md"), "").unwrap();
        fs::write(r.join("A.markdown"), "").unwrap();
        fs::write(r.join("notes.txt"), "").unwrap();
        fs::create_dir_all(r.join("zeta").join("deep")).unwrap();
        fs::write(r.join("zeta").join("deep").join("x.MD"), "").unwrap();
        fs::create_dir(r.join("Alpha")).unwrap();
        fs::write(r.join("Alpha").join("y.md"), "").unwrap();
        fs::create_dir(r.join("empty")).unwrap();
        fs::write(r.join("empty").join("pic.png"), "").unwrap();
        fs::create_dir(r.join(".git")).unwrap();
        fs::write(r.join(".git").join("hidden.md"), "").unwrap();
        fs::create_dir(r.join("node_modules")).unwrap();
        fs::write(r.join("node_modules").join("readme.md"), "").unwrap();

        let root = scan_root(&r.to_string_lossy());
        assert!(!root.missing);
        assert_eq!(root.kind, NodeKind::Dir);
        assert_eq!(names(&root.children), ["Alpha", "zeta", "A.markdown", "b.md"]);

        // A folder holding nothing at all is listed, so a new one can be filled.
        fs::create_dir(r.join("brand new")).unwrap();
        fs::create_dir_all(r.join("outer").join("inner")).unwrap();
        let root = scan_root(&r.to_string_lossy());
        assert_eq!(names(&root.children), ["Alpha", "brand new", "outer", "zeta", "A.markdown", "b.md"]);
        assert!(root.children[1].children.is_empty());
        assert_eq!(names(&root.children[2].children), ["inner"]);
        let zeta = &root.children[3];
        assert_eq!(names(&zeta.children), ["deep"]);
        assert_eq!(names(&zeta.children[0].children), ["x.MD"]);
        assert_eq!(zeta.children[0].children[0].kind, NodeKind::File);
    }

    #[test]
    fn missing_root_is_flagged() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        let root = scan_root(&gone.to_string_lossy());
        assert!(root.missing);
        assert_eq!(root.name, "gone");
        assert!(root.children.is_empty());
    }
}
