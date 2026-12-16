/**
 * The open documents, arranged in up to two tab groups shown side by side.
 * Each group has its own tabs and its own shown tab. A document can have a tab
 * in both groups, but only one per group. The right group exists only while it
 * has tabs: when the left one empties, the right one takes its place.
 */

import { movedPath } from "./paths";

export type Side = "left" | "right";

export interface Tab {
  /** Stays the same for as long as the tab is open, also when it moves. */
  id: string;
  path: string;
}

export interface Layout {
  left: Tab[];
  right: Tab[];
  /** Id of the tab shown in each group; null only when the group is empty. */
  activeLeft: string | null;
  activeRight: string | null;
  /** The group that shortcuts, the tree and the save status refer to. */
  focus: Side;
}

export const EMPTY_LAYOUT: Layout = {
  left: [],
  right: [],
  activeLeft: null,
  activeRight: null,
  focus: "left",
};

/** Narrowest and widest the left group may get, as a share of the width. */
export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;

/** A usable share for the left group; anything unset or odd means half. */
export function clampSplit(ratio: number | null | undefined): number {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) return 0.5;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ratio));
}

export const otherSide = (side: Side): Side => (side === "left" ? "right" : "left");

export function tabsOf(layout: Layout, side: Side): Tab[] {
  return side === "left" ? layout.left : layout.right;
}

export function activeId(layout: Layout, side: Side): string | null {
  return side === "left" ? layout.activeLeft : layout.activeRight;
}

/** The tab shown in a group. */
export function activeTab(layout: Layout, side: Side): Tab | null {
  const id = activeId(layout, side);
  return tabsOf(layout, side).find((t) => t.id === id) ?? null;
}

/** The tab that has the focus. */
export function focusedTab(layout: Layout): Tab | null {
  return activeTab(layout, layout.focus);
}

export function isSplit(layout: Layout): boolean {
  return layout.right.length > 0;
}

export function allTabs(layout: Layout): Tab[] {
  return [...layout.left, ...layout.right];
}

export function findTab(layout: Layout, id: string): { tab: Tab; side: Side; index: number } | null {
  for (const side of ["left", "right"] as const) {
    const index = tabsOf(layout, side).findIndex((t) => t.id === id);
    if (index >= 0) return { tab: tabsOf(layout, side)[index], side, index };
  }
  return null;
}

/** Every open document once, left group first. */
export function openPaths(layout: Layout): string[] {
  return [...new Set(allTabs(layout).map((t) => t.path))];
}

function withGroup(layout: Layout, side: Side, tabs: Tab[], active: string | null): Layout {
  return side === "left"
    ? { ...layout, left: tabs, activeLeft: active }
    : { ...layout, right: tabs, activeRight: active };
}

/** Make the layout obey its rules again after tabs were added or removed. */
function normalize(layout: Layout): Layout {
  let next = layout;
  if (next.left.length === 0 && next.right.length > 0) {
    next = { left: next.right, right: [], activeLeft: next.activeRight, activeRight: null, focus: "left" };
  }
  for (const side of ["left", "right"] as const) {
    const tabs = tabsOf(next, side);
    const active = activeId(next, side);
    if (!tabs.some((t) => t.id === active)) {
      next = withGroup(next, side, tabs, tabs[tabs.length - 1]?.id ?? null);
    }
  }
  if (next.right.length === 0 && next.focus === "right") next = { ...next, focus: "left" };
  return next;
}

/**
 * Show `path` in the focused group: its tab there if it has one, else a new
 * tab (with id `newId`) next to the shown one. A tab the document may have in
 * the other group is left alone, so the same document can be open in both.
 */
export function openIn(layout: Layout, path: string, newId: string, side: Side = layout.focus): Layout {
  const target: Side = side === "right" && !isSplit(layout) && layout.left.length === 0 ? "left" : side;
  const tabs = tabsOf(layout, target);
  const existing = tabs.find((t) => t.path === path);
  if (existing) return { ...withGroup(layout, target, tabs, existing.id), focus: target };
  const at = tabs.findIndex((t) => t.id === activeId(layout, target)) + 1 || tabs.length;
  const next = [...tabs.slice(0, at), { id: newId, path }, ...tabs.slice(at)];
  return normalize({ ...withGroup(layout, target, next, newId), focus: target });
}

/** Show a tab and give its group the focus. */
export function selectTab(layout: Layout, id: string): Layout {
  const found = findTab(layout, id);
  if (!found) return layout;
  if (activeId(layout, found.side) === id && layout.focus === found.side) return layout;
  return { ...withGroup(layout, found.side, tabsOf(layout, found.side), id), focus: found.side };
}

/**
 * Close tabs. A group whose shown tab goes shows the tab that slides into its
 * place, else the one before it.
 */
export function closeTabs(layout: Layout, ids: string[]): Layout {
  let next = layout;
  for (const side of ["left", "right"] as const) {
    const tabs = tabsOf(layout, side);
    const kept = tabs.filter((t) => !ids.includes(t.id));
    if (kept.length === tabs.length) continue;
    let active = activeId(layout, side);
    if (active !== null && ids.includes(active)) {
      const index = tabs.findIndex((t) => t.id === active);
      active =
        tabs.slice(index + 1).find((t) => !ids.includes(t.id))?.id ??
        tabs
          .slice(0, index)
          .reverse()
          .find((t) => !ids.includes(t.id))?.id ??
        null;
    }
    next = withGroup(next, side, kept, active);
  }
  return normalize(next);
}

/**
 * Put a tab at `index` of the group on `side`: a new place in its own group,
 * or a move to the other one. It is shown there and gets the focus. If the
 * other group already has a tab for the same document, the moved tab is
 * dropped and that one is shown instead.
 */
export function moveTab(layout: Layout, id: string, side: Side, index: number): Layout {
  const found = findTab(layout, id);
  if (!found) return layout;
  if (found.side === side) {
    const tabs = tabsOf(layout, side);
    const to = Math.max(0, Math.min(index, tabs.length - 1));
    if (to === found.index) return layout;
    const next = [...tabs];
    next.splice(found.index, 1);
    next.splice(to, 0, found.tab);
    return withGroup(layout, side, next, activeId(layout, side));
  }
  const from = tabsOf(layout, found.side);
  let fromActive = activeId(layout, found.side);
  if (fromActive === id) fromActive = (from[found.index + 1] ?? from[found.index - 1])?.id ?? null;
  let next = withGroup(
    layout,
    found.side,
    from.filter((t) => t.id !== id),
    fromActive,
  );
  const tabs = tabsOf(next, side);
  const twin = tabs.find((t) => t.path === found.tab.path);
  if (twin) {
    next = withGroup(next, side, tabs, twin.id);
  } else {
    const to = Math.max(0, Math.min(index, tabs.length));
    next = withGroup(next, side, [...tabs.slice(0, to), found.tab, ...tabs.slice(to)], found.tab.id);
  }
  // A group left empty disappears: the other one then stands alone.
  return normalize({ ...next, focus: side });
}

/**
 * Open the document of a tab in the other group as well (a new tab with id
 * `newId`, unless it already has one there), and show it there.
 */
export function openBeside(layout: Layout, id: string, newId: string): Layout {
  const found = findTab(layout, id);
  if (!found) return layout;
  return openIn(layout, found.tab.path, newId, otherSide(found.side));
}

/** Back to one group: the right group's tabs join the left one. */
export function joinGroups(layout: Layout): Layout {
  if (!isSplit(layout)) return layout;
  const shown = focusedTab(layout);
  const left = [...layout.left];
  for (const tab of layout.right) {
    if (!left.some((t) => t.path === tab.path)) left.push(tab);
  }
  const active = left.find((t) => t.path === shown?.path)?.id ?? layout.activeLeft;
  return normalize({ left, right: [], activeLeft: active, activeRight: null, focus: "left" });
}

/** Tabs that `joinGroups` would drop: the right group's copies of left tabs. */
export function duplicatesOnJoin(layout: Layout): Tab[] {
  return layout.right.filter((tab) => layout.left.some((t) => t.path === tab.path));
}

/** Show the next (1) or previous (-1) tab of the focused group. */
export function cycle(layout: Layout, step: 1 | -1): Layout {
  const tabs = tabsOf(layout, layout.focus);
  const at = tabs.findIndex((t) => t.id === activeId(layout, layout.focus));
  if (tabs.length < 2 || at < 0) return layout;
  const next = tabs[(at + step + tabs.length) % tabs.length];
  return withGroup(layout, layout.focus, tabs, next.id);
}

/** Every tab of a document in the folder `from` follows it to `to`. */
export function renameFolder(layout: Layout, from: string, to: string): Layout {
  const fix = (tabs: Tab[]) => tabs.map((t) => ({ ...t, path: movedPath(t.path, from, to) ?? t.path }));
  return { ...layout, left: fix(layout.left), right: fix(layout.right) };
}

export function renamePath(layout: Layout, from: string, to: string): Layout {
  const fix = (tabs: Tab[]) => tabs.map((t) => (t.path === from ? { ...t, path: to } : t));
  return { ...layout, left: fix(layout.left), right: fix(layout.right) };
}
