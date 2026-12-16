import type { TreeNode } from "./api";

/** Comparable form of a Windows-or-POSIX path: one separator, no trailing one, case-folded. */
export function pathKey(path: string): string {
  return path
    .replace(/^\\\\\?\\/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

export function isInside(path: string, folder: string): boolean {
  const p = pathKey(path);
  const f = pathKey(folder);
  return p === f || p.startsWith(f + "/");
}

/**
 * Where `path` is after the folder or document `from` was renamed to `to`:
 * the same path with `to` in place of `from`, or null when it is not inside.
 */
export function movedPath(path: string, from: string, to: string): string | null {
  if (!isInside(path, from)) return null;
  const rest = path.slice(from.replace(/[\\/]+$/, "").length);
  return to.replace(/[\\/]+$/, "") + rest;
}

/** `name` inside the folder `dir`, with the folder's kind of separator. */
export function joinPath(dir: string, ...names: string[]): string {
  const sep = dir.includes("\\") || !dir.includes("/") ? "\\" : "/";
  return [dir.replace(/[\\/]+$/, ""), ...names].join(sep);
}

export function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function dirname(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i <= 0 ? path : path.slice(0, i);
}

/** The file node for `path`, plus the folders above it (outermost first). */
export function findFile(
  nodes: TreeNode[],
  path: string,
  ancestors: TreeNode[] = [],
): { node: TreeNode; ancestors: TreeNode[] } | null {
  for (const node of nodes) {
    if (node.kind === "file") {
      if (samePath(node.path, path)) return { node, ancestors };
    } else if (isInside(path, node.path)) {
      const found = findFile(node.children, path, [...ancestors, node]);
      if (found) return found;
    }
  }
  return null;
}

export function countFiles(nodes: TreeNode[]): number {
  return nodes.reduce(
    (n, node) => n + (node.kind === "file" ? 1 : countFiles(node.children)),
    0,
  );
}

const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;
const WINDOWS_ABSOLUTE = /^[a-zA-Z]:[\\/]/;

/**
 * Where an image referenced from a document lives on disk, or null when the
 * link is not a local file (http, data, ...). Relative links are resolved
 * against the document's folder.
 */
export function resolveLocalImage(src: string, docPath: string): string | null {
  let target = src.trim();
  if (!target) return null;
  if (!WINDOWS_ABSOLUTE.test(target) && HAS_SCHEME.test(target)) return null;
  try {
    target = decodeURI(target);
  } catch {
    // keep the raw text if it is not valid percent-encoding
  }
  target = target.split(/[?#]/)[0];
  const absolute = WINDOWS_ABSOLUTE.test(target) || target.startsWith("/");
  const sep = docPath.includes("\\") ? "\\" : "/";
  const joined = absolute ? target : dirname(docPath) + "/" + target;
  const out: string[] = [];
  for (const part of joined.split(/[\\/]/)) {
    if (part === "." || (part === "" && out.length > 0)) continue;
    if (part === "..") {
      if (out.length > 1) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join(sep);
}
