import { describe, expect, it } from "vitest";
import type { PlanItem, TreeNode } from "./api";
import { previewTrees, type PreviewNode } from "./planTree";

const file = (path: string): TreeNode => ({ name: path.split("\\").pop()!, path, kind: "file", children: [], missing: false });
const dir = (path: string, children: TreeNode[]): TreeNode => ({
  name: path.split("\\").pop()!,
  path,
  kind: "dir",
  children,
  missing: false,
});

const tree = [
  dir("C:\\n", [file("C:\\n\\事件迴圈.md"), file("C:\\n\\Promise.md"), file("C:\\n\\其他.md"), dir("C:\\n\\草稿", [file("C:\\n\\草稿\\a.md")])]),
];

const item = (op: string, path: string, to: string | null = null): PlanItem => ({
  op,
  path,
  to,
  reason: "",
  isDir: false,
  layout: false,
  needs: [],
  invalid: null,
});

/** A tree as indented lines: name, then its mark and note. */
const lines = (nodes: PreviewNode[], depth = 0): string[] =>
  nodes.flatMap((n) => [
    `${"  ".repeat(depth)}${n.name}${n.mark ? ` [${n.mark}]` : ""}${n.note ? ` ${n.note}` : ""}`,
    ...lines(n.children, depth + 1),
  ]);

describe("previewTrees", () => {
  const items = [
    item("mkdir", "C:\\n\\非同步"),
    item("move", "C:\\n\\事件迴圈.md", "C:\\n\\非同步\\事件迴圈.md"),
    item("rename", "C:\\n\\Promise.md", "C:\\n\\承諾.md"),
    item("delete", "C:\\n\\草稿"),
  ];

  it("shows only what changes, before and after", () => {
    const { before, after } = previewTrees(tree, items, [true, true, true, true]);
    expect(lines(before)).toEqual([
      "n",
      "  事件迴圈.md [moved-out] 搬到 C:\\n\\非同步\\事件迴圈.md",
      "  Promise.md [moved-out] 改名為「承諾.md」",
      "  草稿 [deleted]",
    ]);
    expect(lines(after)).toEqual([
      "n",
      "  草稿 [deleted]",
      "  非同步 [new]",
      "    事件迴圈.md [moved-in] 從 C:\\n\\事件迴圈.md 搬來",
      "  承諾.md [renamed] 原本叫「Promise.md」",
    ]);
  });

  it("leaves out items that are not selected or cannot be done", () => {
    const { after } = previewTrees(tree, [items[0], { ...items[2], invalid: "x" }], [false, true]);
    expect(after).toEqual([]);
    // Without its folder, a move has nowhere to show up.
    const moved = previewTrees(tree, items.slice(0, 2), [false, true]);
    expect(lines(moved.after)).toEqual([]);
    expect(lines(moved.before)).toEqual(["n", "  事件迴圈.md [moved-out] 搬到 C:\\n\\非同步\\事件迴圈.md"]);
  });
});
