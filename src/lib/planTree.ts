/**
 * The tree before and after a reorganization plan, for the plan screen: only
 * the branches that change are shown, with what happens to each item marked.
 */
import type { PlanItem, TreeNode } from "./api";
import { basename, isInside, samePath } from "./paths";

export type Mark = "" | "new" | "moved-in" | "renamed" | "moved-out" | "deleted";

export interface PreviewNode {
  name: string;
  path: string;
  dir: boolean;
  mark: Mark;
  /** Where it went (before) or where it came from (after). */
  note: string;
  children: PreviewNode[];
}

function copy(nodes: TreeNode[]): PreviewNode[] {
  return nodes.map((n) => ({
    name: n.name,
    path: n.path,
    dir: n.kind === "dir",
    mark: "",
    note: "",
    children: n.kind === "dir" ? copy(n.children) : [],
  }));
}

/** The node at `path`, and the list it is in. */
function find(roots: PreviewNode[], path: string): { node: PreviewNode; list: PreviewNode[] } | null {
  for (const node of roots) {
    if (samePath(node.path, path)) return { node, list: roots };
    if (node.dir && isInside(path, node.path)) {
      const found = find(node.children, path);
      if (found) return found;
    }
  }
  return null;
}

function rebase(node: PreviewNode, path: string) {
  node.path = path;
  const sep = path.includes("\\") ? "\\" : "/";
  for (const child of node.children) rebase(child, `${path}${sep}${child.name}`);
}

function parentOf(path: string): string {
  return path.replace(/[\\/][^\\/]+$/, "");
}

/** Only what changes, and the folders that lead to it. */
function prune(nodes: PreviewNode[]): PreviewNode[] {
  const out: PreviewNode[] = [];
  for (const node of nodes) {
    if (node.mark) {
      // A moved or deleted folder is shown as one line.
      out.push({ ...node, children: node.mark === "new" ? prune(node.children) : [] });
      continue;
    }
    const children = prune(node.children);
    if (children.length > 0) out.push({ ...node, children });
  }
  return out;
}

export function previewTrees(
  tree: TreeNode[],
  items: PlanItem[],
  selected: boolean[],
): { before: PreviewNode[]; after: PreviewNode[] } {
  const before = copy(tree);
  const after = copy(tree);
  items.forEach((item, i) => {
    if (!selected[i] || item.invalid) return;
    if (item.op === "delete") {
      const b = find(before, item.path);
      if (b) b.node.mark = "deleted";
      const a = find(after, item.path);
      if (a) {
        a.node.mark = "deleted";
        a.node.children = [];
      }
      return;
    }
    if (item.op === "mkdir") {
      const parent = find(after, parentOf(item.path));
      const list = parent ? parent.node.children : null;
      if (list && !find(after, item.path)) {
        list.push({ name: basename(item.path), path: item.path, dir: true, mark: "new", note: "", children: [] });
      }
      return;
    }
    if (!item.to) return;
    const rename = item.op === "rename";
    const b = find(before, item.path);
    if (b && !b.node.mark) {
      b.node.mark = "moved-out";
      b.node.note = rename ? `改名為「${basename(item.to)}」` : `搬到 ${item.to}`;
    }
    const a = find(after, item.path);
    const target = find(after, parentOf(item.to));
    if (!a || !target || !target.node.dir) return;
    a.list.splice(a.list.indexOf(a.node), 1);
    a.node.name = basename(item.to);
    rebase(a.node, item.to);
    if (a.node.mark !== "new") {
      a.node.mark = rename ? "renamed" : "moved-in";
      a.node.note = rename ? `原本叫「${basename(item.path)}」` : `從 ${item.path} 搬來`;
    }
    target.node.children.push(a.node);
  });
  return { before: prune(before), after: prune(after) };
}
