//! Keeps links working when a document or a folder is renamed: the addresses
//! of links that pointed at the old place are rewritten, and nothing else in
//! the document changes. Links inside code, web addresses and paths outside
//! the workspace are left alone.

use crate::fsops::{atomic_write, is_markdown};
use crate::tree::is_ignored_dir;
use std::path::{Path, PathBuf};

/// A path as its components; the first is the drive (`C:`), or empty for a
/// path that starts at `/`.
type Parts = Vec<String>;

fn parts_of(path: &str) -> Parts {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    let mut out = Vec::new();
    for (i, part) in path.split(['/', '\\']).enumerate() {
        if part.is_empty() && i > 0 {
            continue;
        }
        out.push(part.to_string());
    }
    out
}

fn key(parts: &[String]) -> String {
    parts.join("/").to_lowercase()
}

/// Whether `inner` is `outer` or lies inside it (letter case does not matter).
fn starts_with(inner: &[String], outer: &[String]) -> bool {
    inner.len() >= outer.len()
        && inner
            .iter()
            .zip(outer)
            .all(|(a, b)| a.to_lowercase() == b.to_lowercase())
}

fn is_windows_absolute(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'/' || b[2] == b'\\')
}

fn has_scheme(text: &str) -> bool {
    let Some(colon) = text.find(':') else {
        return false;
    };
    let scheme = &text[..colon];
    scheme.len() >= 2
        && scheme.chars().next().is_some_and(|c| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
}

fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(value) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(value);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| text.to_string())
}

/// Encodes a path component the way DriftMD writes link addresses: like
/// `encodeURIComponent`, with parentheses encoded too.
fn encode_component(part: &str) -> String {
    let mut out = String::new();
    for byte in part.bytes() {
        let keep = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'');
        if keep {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Only what would break a link written without angle brackets.
fn escape_plain(part: &str) -> String {
    part.replace('%', "%25")
        .replace(' ', "%20")
        .replace('(', "%28")
        .replace(')', "%29")
        .replace('<', "%3C")
        .replace('>', "%3E")
}

/// Resolves `path` (already decoded) against the folder `dir`.
fn resolve(dir: &[String], path: &str) -> Parts {
    let absolute = is_windows_absolute(path) || path.starts_with('/') || path.starts_with('\\');
    let mut out: Parts = if absolute { Vec::new() } else { dir.to_vec() };
    for (i, part) in path.split(['/', '\\']).enumerate() {
        match part {
            "" if absolute && i == 0 => out.push(String::new()),
            "" | "." => {}
            ".." => {
                if out.len() > 1 {
                    out.pop();
                }
            }
            _ => out.push(part.to_string()),
        }
    }
    out
}

/// Where a path inside `from` is after `from` was renamed to `to`.
fn moved(target: &[String], from: &[String], to: &[String]) -> Option<Parts> {
    if !starts_with(target, from) {
        return None;
    }
    let mut out = to.to_vec();
    out.extend_from_slice(&target[from.len()..]);
    Some(out)
}

/// The components that lead from the folder `dir` to `target`, or None when
/// they are on different drives.
fn relative(dir: &[String], target: &[String]) -> Option<Vec<String>> {
    if dir.is_empty() || target.is_empty() || dir[0].to_lowercase() != target[0].to_lowercase() {
        return None;
    }
    let mut common = 0;
    while common < dir.len()
        && common < target.len()
        && dir[common].to_lowercase() == target[common].to_lowercase()
    {
        common += 1;
    }
    let mut out: Vec<String> = dir[common..].iter().map(|_| "..".to_string()).collect();
    out.extend(target[common..].iter().cloned());
    Some(out)
}

/// A link address found in a document: its byte range, and whether it is
/// written between angle brackets.
#[derive(Debug, PartialEq)]
struct Address {
    start: usize,
    end: usize,
    angled: bool,
}

/// The address of a link starting at byte `at` of `line` (just after `(` or
/// after the `:` of a reference definition), or None.
fn address_at(line: &str, at: usize, offset: usize) -> Option<Address> {
    let bytes = line.as_bytes();
    let mut i = at;
    while i < bytes.len() && (bytes[i] == b' ' || bytes[i] == b'\t') {
        i += 1;
    }
    if i >= bytes.len() {
        return None;
    }
    if bytes[i] == b'<' {
        let close = line[i + 1..].find('>')? + i + 1;
        return (close > i + 1).then_some(Address {
            start: offset + i + 1,
            end: offset + close,
            angled: true,
        });
    }
    let start = i;
    let mut depth = 0i32;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => i += 1,
            b'(' => depth += 1,
            b')' if depth == 0 => break,
            b')' => depth -= 1,
            b' ' | b'\t' => break,
            _ => {}
        }
        i += 1;
    }
    let end = i.min(bytes.len());
    (end > start).then_some(Address {
        start: offset + start,
        end: offset + end,
        angled: false,
    })
}

/// Every link address in a Markdown text, outside code blocks and code spans.
fn addresses(text: &str) -> Vec<Address> {
    let mut found = Vec::new();
    let mut fence: Option<(u8, usize)> = None;
    let mut offset = 0;
    for raw in text.split_inclusive('\n') {
        let line = raw.trim_end_matches(['\n', '\r']);
        let here = offset;
        offset += raw.len();
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        let run = |c: u8| trimmed.bytes().take_while(|b| *b == c).count();

        if let Some((c, n)) = fence {
            if indent <= 3 && run(c) >= n && trimmed[run(c)..].trim().is_empty() {
                fence = None;
            }
            continue;
        }
        if indent <= 3 {
            for c in [b'`', b'~'] {
                let n = run(c);
                if n >= 3 && !(c == b'`' && trimmed[n..].contains('`')) {
                    fence = Some((c, n));
                }
            }
            if fence.is_some() {
                continue;
            }
            // A reference definition: `[label]: address`.
            if trimmed.starts_with('[') && !trimmed.starts_with("[^") {
                if let Some(close) = trimmed.find("]:") {
                    let at = indent + close + 2;
                    if let Some(address) = address_at(line, at, here) {
                        found.push(address);
                        continue;
                    }
                }
            }
        }

        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            match bytes[i] {
                b'\\' => i += 2,
                b'`' => {
                    let n = bytes[i..].iter().take_while(|b| **b == b'`').count();
                    let ticks = "`".repeat(n);
                    let mut search = i + n;
                    let mut closed = None;
                    while let Some(pos) = line[search..].find(&ticks) {
                        let at = search + pos;
                        let len = bytes[at..].iter().take_while(|b| **b == b'`').count();
                        if len == n {
                            closed = Some(at + n);
                            break;
                        }
                        search = at + len;
                    }
                    i = closed.unwrap_or(i + n);
                }
                b']' if bytes.get(i + 1) == Some(&b'(') => {
                    if let Some(address) = address_at(line, i + 2, here) {
                        i = address.end - here;
                        found.push(address);
                    } else {
                        i += 2;
                    }
                }
                _ => i += 1,
            }
        }
    }
    found
}

/// The new address for a link written in a document that was at `doc_old`
/// and is now at `doc_new`, after `from` was renamed to `to`; None when the
/// address can stay as it is.
fn new_address(
    address: &str,
    angled: bool,
    doc_old: &[String],
    doc_new: &[String],
    from: &[String],
    to: &[String],
    roots: &[Parts],
) -> Option<String> {
    if address.is_empty() || address.starts_with('#') {
        return None;
    }
    if !is_windows_absolute(address) && has_scheme(address) {
        return None;
    }
    let split = address.find(['#', '?']).unwrap_or(address.len());
    let (path_text, suffix) = address.split_at(split);
    if path_text.is_empty() {
        return None;
    }
    let decoded = percent_decode(path_text);
    let old_dir = &doc_old[..doc_old.len() - 1];
    let new_dir = &doc_new[..doc_new.len() - 1];
    let target = resolve(old_dir, &decoded);
    if !roots.iter().any(|root| starts_with(&target, root)) {
        return None;
    }
    let wanted = moved(&target, from, to).unwrap_or_else(|| target.clone());
    // Still pointing at the right place from where the document is now.
    if key(&resolve(new_dir, &decoded)) == key(&wanted) {
        return None;
    }

    let absolute = is_windows_absolute(&decoded) || decoded.starts_with('/');
    let segments = if absolute {
        wanted.clone()
    } else {
        relative(new_dir, &wanted).unwrap_or_else(|| wanted.clone())
    };
    let encoded = !angled && path_text.contains('%');
    let mut out: Vec<String> = segments
        .iter()
        .enumerate()
        .map(|(i, part)| {
            if (absolute && i == 0) || angled {
                part.clone()
            } else if encoded {
                encode_component(part)
            } else {
                escape_plain(part)
            }
        })
        .collect();
    if !absolute && path_text.starts_with("./") && out.first().is_none_or(|p| p != "..") {
        out.insert(0, ".".to_string());
    }
    let mut text = out.join("/");
    if absolute && wanted.first().is_some_and(|p| p.is_empty()) && !text.starts_with('/') {
        text.insert(0, '/');
    }
    if path_text.ends_with('/') && !text.ends_with('/') {
        text.push('/');
    }
    text.push_str(suffix);
    (text != address).then_some(text)
}

/// The text of a document with its links updated, or None when none needed
/// to change. `doc_old` is where the document was before the rename,
/// `doc_new` where it is now.
pub fn relink_text(
    text: &str,
    doc_old: &Path,
    doc_new: &Path,
    from: &Path,
    to: &Path,
    roots: &[String],
) -> Option<String> {
    let doc_old = parts_of(&doc_old.to_string_lossy());
    let doc_new = parts_of(&doc_new.to_string_lossy());
    let from = parts_of(&from.to_string_lossy());
    let to = parts_of(&to.to_string_lossy());
    let roots: Vec<Parts> = roots.iter().map(|r| parts_of(r)).collect();
    if doc_old.len() < 2 || doc_new.len() < 2 {
        return None;
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let mut changed = false;
    for found in addresses(text) {
        let address = &text[found.start..found.end];
        if let Some(new) = new_address(address, found.angled, &doc_old, &doc_new, &from, &to, &roots) {
            out.push_str(&text[last..found.start]);
            out.push_str(&new);
            last = found.end;
            changed = true;
        }
    }
    if !changed {
        return None;
    }
    out.push_str(&text[last..]);
    Some(out)
}

fn markdown_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            if !is_ignored_dir(&entry.file_name().to_string_lossy()) {
                markdown_files(&path, out);
            }
        } else if kind.is_file() && is_markdown(&path) {
            out.push(path);
        }
    }
}

/// What updating the links after a rename did.
#[derive(Debug, Default, PartialEq)]
pub struct Relinked {
    /// Documents whose links were updated.
    pub updated: Vec<PathBuf>,
    /// Documents that needed an update but could not be written.
    pub failed: Vec<PathBuf>,
}

/// After `from` (a document or a folder) was renamed to `to`, update the
/// links in every Markdown document under `roots`. Documents without an
/// affected link are not touched.
pub fn relink_all(roots: &[String], from: &Path, to: &Path) -> Relinked {
    let mut files = Vec::new();
    for root in roots {
        markdown_files(Path::new(root), &mut files);
    }
    let from_parts = parts_of(&from.to_string_lossy());
    let to_parts = parts_of(&to.to_string_lossy());
    let mut result = Relinked::default();
    for file in files {
        let here = parts_of(&file.to_string_lossy());
        // A document inside a renamed folder was at the old place before.
        let before = moved(&here, &to_parts, &from_parts)
            .map(|p| PathBuf::from(p.join(std::path::MAIN_SEPARATOR_STR)))
            .unwrap_or_else(|| file.clone());
        let Ok(bytes) = std::fs::read(&file) else {
            continue;
        };
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        if let Some(next) = relink_text(&text, &before, &file, from, to, roots) {
            match atomic_write(&file, next.as_bytes()) {
                Ok(()) => result.updated.push(file),
                Err(_) => result.failed.push(file),
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = r"C:\notes";

    fn relink(text: &str, doc: &str, from: &str, to: &str) -> Option<String> {
        relink_doc(text, doc, doc, from, to)
    }

    fn relink_doc(text: &str, before: &str, after: &str, from: &str, to: &str) -> Option<String> {
        relink_text(
            text,
            Path::new(before),
            Path::new(after),
            Path::new(from),
            Path::new(to),
            &[ROOT.to_string()],
        )
    }

    #[test]
    fn a_renamed_document_is_linked_by_its_new_name() {
        let text = "見 [閉包](closure.md) 與 [閉包的例子](./closure.md#例子)。\n";
        assert_eq!(
            relink(text, r"C:\notes\index.md", r"C:\notes\closure.md", r"C:\notes\閉包.md").unwrap(),
            "見 [閉包](閉包.md) 與 [閉包的例子](./閉包.md#例子)。\n"
        );
    }

    #[test]
    fn links_from_other_folders_follow_a_renamed_folder() {
        let text = "[a](../未分類/a.md)\n[b](../未分類/sub/b.md#x)\n[c](../其他/c.md)\n";
        assert_eq!(
            relink(text, r"C:\notes\日誌\d.md", r"C:\notes\未分類", r"C:\notes\型別系統").unwrap(),
            "[a](../型別系統/a.md)\n[b](../型別系統/sub/b.md#x)\n[c](../其他/c.md)\n"
        );
    }

    #[test]
    fn links_inside_a_renamed_folder_stay_as_they_are() {
        // The document moved with its folder; its links are all still right.
        let text = "[b](b.md) [up](../x.md) [same](../未分類/b.md)\n";
        assert_eq!(
            relink_doc(
                text,
                r"C:\notes\未分類\a.md",
                r"C:\notes\型別系統\a.md",
                r"C:\notes\未分類",
                r"C:\notes\型別系統"
            )
            .unwrap(),
            "[b](b.md) [up](../x.md) [same](b.md)\n"
        );
        assert_eq!(
            relink_doc(
                "[b](b.md)\n",
                r"C:\notes\未分類\a.md",
                r"C:\notes\型別系統\a.md",
                r"C:\notes\未分類",
                r"C:\notes\型別系統"
            ),
            None
        );
    }

    #[test]
    fn the_way_an_address_is_written_is_kept() {
        let from = r"C:\notes\old name";
        let to = r"C:\notes\new (2)";
        let doc = r"C:\notes\a.md";
        assert_eq!(relink("[x](<old name/b.md>)", doc, from, to).unwrap(), "[x](<new (2)/b.md>)");
        assert_eq!(relink("[x](old%20name/b.md)", doc, from, to).unwrap(), "[x](new%20%282%29/b.md)");
        assert_eq!(
            relink("[x](%E8%88%8A/b.md)", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(),
            "[x](%E6%96%B0/b.md)"
        );
        assert_eq!(relink("[x](舊/b.md \"標題\")", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(), "[x](新/b.md \"標題\")");
        assert_eq!(relink("![圖](舊/p.png)", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(), "![圖](新/p.png)");
        assert_eq!(relink("[ref]: 舊/b.md\n", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(), "[ref]: 新/b.md\n");
        assert_eq!(
            relink("[x](C:/notes/舊/b.md)", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(),
            "[x](C:/notes/新/b.md)"
        );
        assert_eq!(relink("[x](舊/)", doc, r"C:\notes\舊", r"C:\notes\新").unwrap(), "[x](新/)");
        // Letter case of the old name does not matter on Windows.
        assert_eq!(relink("[x](OLD/b.md)", doc, r"C:\notes\old", r"C:\notes\new").unwrap(), "[x](new/b.md)");
    }

    #[test]
    fn only_the_addresses_change() {
        let text = "# 標題\r\n\r\n* 項目 [x](舊/b.md)\r\n\r\n| a | b |\r\n|---|---|\r\n| [y](舊/c.md) |  |\r\n";
        assert_eq!(
            relink(text, r"C:\notes\a.md", r"C:\notes\舊", r"C:\notes\新").unwrap(),
            "# 標題\r\n\r\n* 項目 [x](新/b.md)\r\n\r\n| a | b |\r\n|---|---|\r\n| [y](新/c.md) |  |\r\n"
        );
    }

    #[test]
    fn code_web_addresses_and_outside_paths_are_left_alone() {
        let text = "```\n[x](舊/b.md)\n```\n`[y](舊/b.md)` [w](https://e.com/舊/b.md) [m](mailto:a@b.c) [h](#舊) [o](../outside/舊/b.md)\n~~~md\n[z](舊/b.md)\n~~~\n";
        assert_eq!(relink(text, r"C:\notes\a.md", r"C:\notes\舊", r"C:\notes\新"), None);
    }

    #[test]
    fn unaffected_documents_are_not_changed() {
        assert_eq!(relink("[x](其他/b.md) 文字\n", r"C:\notes\a.md", r"C:\notes\舊", r"C:\notes\新"), None);
        assert_eq!(relink("沒有連結\n", r"C:\notes\a.md", r"C:\notes\舊", r"C:\notes\新"), None);
    }

    #[test]
    fn addresses_are_found_only_outside_code() {
        let text = "a [x](b.md) `[y](c.md)` ``[z](d.md)`` [w](<e f.md>)\n";
        let found: Vec<&str> = addresses(text).iter().map(|a| &text[a.start..a.end]).collect();
        assert_eq!(found, ["b.md", "e f.md"]);
        let nested = "[x](a(1).md)";
        let found: Vec<&str> = addresses(nested).iter().map(|a| &nested[a.start..a.end]).collect();
        assert_eq!(found, ["a(1).md"]);
    }

    #[test]
    fn relink_all_updates_documents_on_disk_and_counts_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir_all(root.join("新")).unwrap();
        std::fs::create_dir_all(root.join("其他")).unwrap();
        std::fs::write(root.join("新").join("a.md"), "[b](b.md) [o](../其他/c.md)\n").unwrap();
        std::fs::write(root.join("新").join("b.md"), "b\n").unwrap();
        std::fs::write(root.join("其他").join("c.md"), "[a](../舊/a.md#x)\n").unwrap();
        std::fs::write(root.join("index.md"), "- [a](舊/a.md)\n- [web](https://x.y)\n").unwrap();
        std::fs::write(root.join("plain.md"), "nothing\n").unwrap();
        let roots = vec![root.to_string_lossy().to_string()];

        let result = relink_all(&roots, &root.join("舊"), &root.join("新"));
        let mut updated: Vec<String> = result
            .updated
            .iter()
            .map(|p| p.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"))
            .collect();
        updated.sort();
        assert_eq!(updated, ["index.md", "其他/c.md"]);
        assert!(result.failed.is_empty());
        assert_eq!(std::fs::read_to_string(root.join("其他").join("c.md")).unwrap(), "[a](../新/a.md#x)\n");
        assert_eq!(
            std::fs::read_to_string(root.join("index.md")).unwrap(),
            "- [a](新/a.md)\n- [web](https://x.y)\n"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("新").join("a.md")).unwrap(),
            "[b](b.md) [o](../其他/c.md)\n"
        );
    }
}
