import { describe, expect, it } from "vitest";
import {
  activeTab,
  clampSplit,
  closeTabs,
  cycle,
  duplicatesOnJoin,
  EMPTY_LAYOUT,
  focusedTab,
  isSplit,
  joinGroups,
  moveTab,
  openBeside,
  openIn,
  openPaths,
  renameFolder,
  renamePath,
  selectTab,
  type Layout,
} from "./split";

/** Build a layout by opening paths; ids are the path plus a counter. */
let counter = 0;
const id = () => `t${++counter}`;
const open = (layout: Layout, ...paths: string[]) => paths.reduce((l, p) => openIn(l, p, id()), layout);
const names = (layout: Layout) =>
  `${layout.left.map((t) => t.path).join("")}|${layout.right.map((t) => t.path).join("")}`;
const shown = (layout: Layout) =>
  `${activeTab(layout, "left")?.path ?? "-"}|${activeTab(layout, "right")?.path ?? "-"}`;
const tabId = (layout: Layout, side: "left" | "right", path: string) =>
  (side === "left" ? layout.left : layout.right).find((t) => t.path === path)!.id;

/** abc on the left (c shown), then c also opened on the right with d: abc|cd, focus right on d. */
function split(): Layout {
  let l = open(EMPTY_LAYOUT, "a", "b", "c");
  l = openBeside(l, tabId(l, "left", "c"), id());
  return open(l, "d");
}

describe("tab groups", () => {
  it("opens documents next to the shown tab of the focused group", () => {
    let l = open(EMPTY_LAYOUT, "a", "b");
    expect([names(l), shown(l), isSplit(l)]).toEqual(["ab|", "b|-", false]);
    l = selectTab(l, tabId(l, "left", "a"));
    l = open(l, "c");
    expect([names(l), shown(l)]).toEqual(["acb|", "c|-"]);
    // Already open in this group: just shown.
    expect(names(open(l, "b"))).toBe("acb|");
    expect(shown(open(l, "b"))).toBe("b|-");
  });

  it("opens a tab's document in the other group as well", () => {
    const l = split();
    expect([names(l), shown(l), l.focus]).toEqual(["abc|cd", "c|d", "right"]);
    expect(openPaths(l)).toEqual(["a", "b", "c", "d"]);
    // Asking again shows the copy that is already there.
    const again = openBeside(l, tabId(l, "left", "c"), id());
    expect([names(again), shown(again)]).toEqual(["abc|cd", "c|c"]);
    // From the right group it goes to the left.
    const back = openBeside(l, tabId(l, "right", "d"), id());
    expect([names(back), shown(back), back.focus]).toEqual(["abcd|cd", "d|d", "left"]);
  });

  it("opens from the tree in the focused group even when the other shows the document", () => {
    let l = split();
    l = open(l, "a");
    expect([names(l), shown(l), l.focus]).toEqual(["abc|cda", "c|a", "right"]);
  });

  it("selecting a tab focuses its group", () => {
    const l = split();
    const next = selectTab(l, tabId(l, "left", "a"));
    expect([shown(next), next.focus, focusedTab(next)?.path]).toEqual(["a|d", "left", "a"]);
    expect(selectTab(next, tabId(l, "left", "a"))).toBe(next);
    expect(selectTab(l, "nope")).toBe(l);
  });

  it("reorders within a group", () => {
    const l = split();
    const moved = moveTab(l, tabId(l, "left", "a"), "left", 2);
    expect([names(moved), shown(moved), moved.focus]).toEqual(["bca|cd", "c|d", "right"]);
    expect(moveTab(l, tabId(l, "left", "a"), "left", 0)).toBe(l);
    expect(names(moveTab(l, tabId(l, "left", "c"), "left", -9))).toBe("cab|cd");
  });

  it("moves a tab to the other group, where it is shown", () => {
    const l = split();
    const moved = moveTab(l, tabId(l, "left", "a"), "right", 1);
    expect([names(moved), shown(moved), moved.focus]).toEqual(["bc|cad", "c|a", "right"]);
    // The tab keeps its id, so its editor is the same one.
    expect(tabId(moved, "right", "a")).toBe(tabId(l, "left", "a"));
    // Moving the shown tab away shows its neighbour.
    const away = moveTab(l, tabId(l, "left", "c"), "right", 0);
    expect([names(away), shown(away)]).toEqual(["ab|cd", "b|c"]);
  });

  it("does not make a second tab for a document the target group has", () => {
    const l = split();
    const moved = moveTab(l, tabId(l, "left", "c"), "right", 5);
    expect([names(moved), shown(moved)]).toEqual(["ab|cd", "b|c"]);
    expect(tabId(moved, "right", "c")).toBe(tabId(l, "right", "c"));
  });

  it("creates the right group by moving a tab there, and removes it when emptied", () => {
    let l = open(EMPTY_LAYOUT, "a", "b");
    l = moveTab(l, tabId(l, "left", "b"), "right", 0);
    expect([names(l), shown(l), l.focus, isSplit(l)]).toEqual(["a|b", "a|b", "right", true]);
    const back = moveTab(l, tabId(l, "right", "b"), "left", 0);
    expect([names(back), shown(back), back.focus, isSplit(back)]).toEqual(["ba|", "b|-", "left", false]);
    // The last left tab moved right: one group remains.
    const merged = moveTab(l, tabId(l, "left", "a"), "right", 1);
    expect([names(merged), shown(merged), merged.focus]).toEqual(["ba|", "a|-", "left"]);
    // A lone tab has nowhere to go.
    const lone = open(EMPTY_LAYOUT, "a");
    expect(names(moveTab(lone, tabId(lone, "left", "a"), "right", 0))).toBe("a|");
  });

  it("closing shows the neighbour, and an emptied group goes away", () => {
    const l = split();
    const one = closeTabs(l, [tabId(l, "left", "c")]);
    expect([names(one), shown(one)]).toEqual(["ab|cd", "b|d"]);
    const right = closeTabs(l, [tabId(l, "right", "c"), tabId(l, "right", "d")]);
    expect([names(right), shown(right), right.focus, isSplit(right)]).toEqual(["abc|", "c|-", "left", false]);
    const left = closeTabs(l, l.left.map((t) => t.id));
    expect([names(left), shown(left), left.focus]).toEqual(["cd|", "d|-", "left"]);
    expect(closeTabs(l, [...l.left, ...l.right].map((t) => t.id))).toEqual(EMPTY_LAYOUT);
    const middle = closeTabs(selectTab(l, tabId(l, "left", "b")), [tabId(l, "left", "b")]);
    expect(shown(middle)).toBe("c|d");
  });

  it("joins the groups, keeping one tab per document and the focused one shown", () => {
    const l = split();
    expect(duplicatesOnJoin(l).map((t) => t.path)).toEqual(["c"]);
    const joined = joinGroups(l);
    expect([names(joined), shown(joined), isSplit(joined)]).toEqual(["abcd|", "d|-", false]);
    expect(tabId(joined, "left", "c")).toBe(tabId(l, "left", "c"));
    const focusedCopy = joinGroups(selectTab(l, tabId(l, "right", "c")));
    expect(shown(focusedCopy)).toBe("c|-");
    const single = open(EMPTY_LAYOUT, "a");
    expect(joinGroups(single)).toBe(single);
  });

  it("cycles through the focused group only", () => {
    const l = split();
    expect(shown(cycle(l, 1))).toBe("c|c");
    expect(shown(cycle(cycle(l, 1), 1))).toBe("c|d");
    const left = selectTab(l, tabId(l, "left", "a"));
    expect(shown(cycle(left, -1))).toBe("c|d");
    const lone = open(EMPTY_LAYOUT, "a");
    expect(cycle(lone, 1)).toBe(lone);
  });

  it("follows a rename in both groups", () => {
    expect(names(renamePath(split(), "c", "z"))).toBe("abz|zd");
  });

  it("follows a renamed folder in both groups", () => {
    let layout = open(EMPTY_LAYOUT, "C:\\n\\old\\a.md", "C:\\n\\older.md", "C:\\n\\OLD\\sub\\b.md");
    layout = renameFolder(layout, "C:\\n\\old", "C:\\n\\new");
    expect(layout.left.map((t) => t.path)).toEqual(["C:\\n\\new\\a.md", "C:\\n\\older.md", "C:\\n\\new\\sub\\b.md"]);
  });

  it("keeps the divider within bounds, defaulting to the middle", () => {
    expect(clampSplit(0)).toBe(0.5);
    expect(clampSplit(undefined)).toBe(0.5);
    expect(clampSplit(Number.NaN)).toBe(0.5);
    expect(clampSplit(0.35)).toBe(0.35);
    expect(clampSplit(0.05)).toBe(0.2);
    expect(clampSplit(0.99)).toBe(0.8);
  });
});
