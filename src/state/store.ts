import { create } from "zustand";
import {
  api,
  errorMessage,
  type AppConfig,
  type Changed,
  type NewTopic,
  type Plan,
  type PlanApplied,
  type TerminalSize,
  type TreeNode,
  type Workspace,
} from "../lib/api";
import { classifyLink, isMarkdownPath } from "../lib/links";
import { basename, findFile, isInside, movedPath, samePath } from "../lib/paths";
import type { WidthSetting } from "../lib/contentWidth";
import {
  activeTab,
  allTabs,
  clampSplit,
  closeTabs as closeLayoutTabs,
  cycle,
  EMPTY_LAYOUT,
  findTab,
  focusedTab,
  isSplit,
  joinGroups as joinLayoutGroups,
  moveTab as moveLayoutTab,
  openBeside as openLayoutBeside,
  openIn,
  openPaths,
  otherSide,
  renameFolder as renameLayoutFolder,
  renamePath,
  selectTab as selectLayoutTab,
  tabsOf,
  type Layout,
  type Side,
  type Tab,
} from "../lib/split";
import type { ThemeSetting } from "../lib/theme";
import { isView, OVERVIEW } from "../lib/views";
import { planTitle, updatedText, type ChangeNotice } from "../lib/changes";

export type SaveStatus = "saved" | "dirty" | "saving" | "error";

interface State {
  ready: boolean;
  config: AppConfig;
  tree: TreeNode[];
  treeLoading: boolean;
  /** Expanded folder paths of the active workspace. */
  expanded: Set<string>;
  /** The open tabs: one group, or two shown side by side. */
  layout: Layout;
  /** Every open document once (left group first). Follows `layout`. */
  tabs: string[];
  /** The document of the tab that has the focus, or null. Follows `layout`. */
  activePath: string | null;
  /** Open a tab's document in the other group as well, and show it there. */
  openBeside(id: string): void;
  /** Move a tab to the other group. */
  moveToOther(id: string): void;
  /** Back to one group; the right group's tabs join the left one. */
  joinGroups(): Promise<void>;
  /** Share of the width the left group gets when two are shown. */
  setSplitRatio(ratio: number): void;
  /** Whether the two groups' documents are being compared instead of edited. */
  comparing: boolean;
  setComparing(on: boolean): void;
  /** The group a tab being dragged would move to if dropped now. */
  dropSide: Side | null;
  setDropSide(side: Side | null): void;
  /** Save status of each open tab (by tab id), reported by its editor. */
  docStatus: Record<string, SaveStatus>;
  error: string | null;

  init(): Promise<void>;
  reloadTree(): Promise<void>;
  /** Show a document: switch to its tab, opening one if needed. */
  openFile(path: string): Promise<void>;
  /**
   * Follow a link found in the document `from`: another document of the
   * workspace opens in a tab, a web address in the system's browser.
   */
  openLink(from: string, href: string): Promise<void>;
  /** A heading waiting to be scrolled to once its document is shown. */
  pendingAnchor: { path: string; anchor: string } | null;
  clearAnchor(): void;
  /** Text waiting to be found and scrolled to once its document is shown. */
  pendingText: { path: string; text: string } | null;
  /** Open a document and scroll to the first block that contains `text`. */
  openAt(path: string, text: string): void;
  clearText(): void;
  /** Open a file handed over by the system (file association, command line). */
  openExternal(path: string): Promise<void>;
  /** Show a tab (by id) and give its group the focus. */
  selectTab(id: string): void;
  closeTab(id: string): Promise<void>;
  /** Close several tabs at once, saving their pending edits first. */
  closeTabs(ids: string[]): Promise<void>;
  /** Put a tab at position `index` of the group on `side`. */
  moveTab(id: string, side: Side, index: number): void;
  /** Move to the next (1) or previous (-1) tab of the focused group, wrapping around. */
  cycleTab(step: 1 | -1): void;
  toggleExpanded(path: string): void;
  /** Folder in which a new document is being named, if any. */
  creatingIn: string | null;
  /** Whether the name being typed is for a document or a folder. */
  creatingKind: "file" | "dir";
  startCreate(dir: string, kind?: "file" | "dir"): void;
  /** Make an empty folder in `dir`; false if the name was refused. */
  createFolder(dir: string, name: string): Promise<boolean>;
  cancelCreate(): void;
  /** Create a document in `dir` and open it. False if it could not be created. */
  createFile(dir: string, name: string): Promise<boolean>;
  /** Document or folder being renamed in the tree, if any. */
  renaming: string | null;
  startRename(path: string): void;
  cancelRename(): void;
  /** Rename a document, keeping its tab. False if it could not be renamed. */
  renameFile(path: string, name: string): Promise<boolean>;
  /** Move a document to the recycle bin and close its tab. */
  deleteFile(path: string): Promise<void>;
  /**
   * Rename a folder inside a workspace folder. Tabs of its documents follow
   * it, and links to them are updated. False if it could not be renamed.
   */
  renameFolder(path: string, name: string): Promise<boolean>;
  /** Save and close the folder's documents, then move it to the recycle bin. */
  deleteFolder(path: string): Promise<void>;
  switchWorkspace(id: string): Promise<void>;
  createWorkspace(name: string): Promise<boolean>;
  /** Create a learning topic and open its map. False if it could not be created. */
  createTopic(topic: NewTopic): Promise<boolean>;
  renameWorkspace(id: string, name: string): Promise<boolean>;
  deleteWorkspace(id: string): Promise<void>;
  addFolder(path: string): Promise<void>;
  removeFolder(path: string): Promise<void>;
  toggleSidebar(): void;
  setTheme(theme: ThemeSetting): void;
  setContentWidth(width: WidthSetting): void;
  /** Expand or shrink the terminal small window, optionally with a new size. */
  setTerminal(open: boolean, size?: TerminalSize): void;
  setError(message: string | null): void;
  setDocStatus(id: string, status: SaveStatus | null): void;
  /** Save pending edits of every open document. */
  flushAll(): Promise<void>;
  /** What the last rename, applied plan or undo did, until it goes away. */
  notice: ChangeNotice | null;
  dismissNotice(): void;
  /** Take back the change a notice is about. */
  undoChange(id: string): Promise<void>;
  /** The reorganization plan the agent handed in, waiting for the user. */
  plan: Plan | null;
  /** Look for a new plan of the active workspace. */
  checkPlan(): Promise<void>;
  /** Apply the selected items of the shown plan. Null if it could not be applied. */
  applyPlan(selected: boolean[]): Promise<PlanApplied | null>;
  /** Put the shown plan away without applying it. */
  dismissPlan(): Promise<void>;
}

export function activeWorkspace(config: AppConfig): Workspace | null {
  return config.workspaces.find((w) => w.id === config.activeWorkspaceId) ?? null;
}

/**
 * Each open editor (one per tab) registers how to save its pending edits, so
 * they can be settled before its tab closes or the workspace changes.
 */
const flushers = new Map<string, { path: string; flush: () => Promise<void> }>();

/**
 * Paths that were just deleted or renamed away. An editor still open on one
 * must not write to it, or the file would come back.
 */
const gone = new Set<string>();

export function isGone(path: string): boolean {
  return gone.has(path);
}

export function registerFlush(id: string, path: string, flush: () => Promise<void>): () => void {
  gone.delete(path);
  const entry = { path, flush };
  flushers.set(id, entry);
  return () => {
    if (flushers.get(id) === entry) flushers.delete(id);
  };
}

/**
 * A document open in both groups has two editors. Each tells the other what
 * it saved, so the copy follows at once instead of waiting to notice the
 * change on disk.
 */
type SavedListener = (content: string, mtime: number) => void;
const savedListeners = new Map<string, { path: string; listener: SavedListener }>();

export function onSavedElsewhere(id: string, path: string, listener: SavedListener): () => void {
  const entry = { path, listener };
  savedListeners.set(id, entry);
  return () => {
    if (savedListeners.get(id) === entry) savedListeners.delete(id);
  };
}

export function announceSaved(id: string, path: string, content: string, mtime: number): void {
  for (const [other, entry] of savedListeners) {
    if (other !== id && entry.path === path) entry.listener(content, mtime);
  }
}

let nextTabId = 1;
const newTabId = () => `tab-${nextTabId++}`;

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let initStarted = false;

export const useStore = create<State>((set, get) => {
  /** Remember the tabs, shown document and expanded folders of the active workspace. */
  const persistNow = async () => {
    const { config, expanded, layout } = get();
    const ws = activeWorkspace(config);
    if (!ws) return;
    // Views of a learning topic are remembered with it like documents.
    const inWorkspace = (p: string) => isView(p) || ws.folders.some((f) => isInside(p, f));
    // Files opened from outside the workspace are not remembered with it.
    const pathsOf = (side: Side) => tabsOf(layout, side).map((t) => t.path).filter(inWorkspace);
    const shownIn = (side: Side, files: string[]): string | null => {
      const shown = activeTab(layout, side)?.path;
      return shown !== undefined && files.includes(shown) ? shown : (files[files.length - 1] ?? null);
    };
    let openFiles = pathsOf("left");
    let rightFiles = pathsOf("right");
    let focus: Side = layout.focus;
    let last: string | null = shownIn("left", openFiles);
    let beside: string | null = shownIn("right", rightFiles);
    if (openFiles.length === 0) {
      // Only the right group has something to remember: it is the one group.
      openFiles = rightFiles;
      last = beside;
      rightFiles = [];
      beside = null;
      focus = "left";
    }
    const side = rightFiles.length > 0 && focus === "right" ? "right" : "";
    const expandedList = [...expanded];
    set({
      config: {
        ...config,
        workspaces: config.workspaces.map((w) =>
          w.id === ws.id
            ? {
                ...w,
                lastOpenedFile: last,
                openFiles,
                expanded: expandedList,
                rightFiles,
                besideFile: beside,
                activeSide: side,
              }
            : w,
        ),
      },
    });
    await api
      .saveUiState(ws.id, last, openFiles, expandedList, rightFiles, beside, side)
      .catch(() => {});
  };

  const persistUi = () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void persistNow();
    }, 400);
  };

  const flushDocs = async (paths?: string[]) => {
    const targets = [...flushers.values()].filter((f) => !paths || paths.includes(f.path));
    // One document that cannot be saved must not hold up the others.
    await Promise.allSettled(targets.map((f) => f.flush()));
  };

  /**
   * Settle everything that belongs to the current workspace before moving
   * away: unsaved edits, then the remembered UI state.
   */
  const settle = async () => {
    await flushDocs();
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
      await persistNow();
    }
  };

  const flushTabs = async (ids: string[]) => {
    await Promise.allSettled(ids.map((id) => flushers.get(id)?.flush()));
  };

  /**
   * Save every open document and wait until each says it is saved, so that
   * updating links on disk meets no unsaved edits. Throws if one cannot be.
   */
  const saveAllFirst = async () => {
    await flushDocs();
    // The editors report their status a moment after the save returns.
    const settled = () => Object.values(get().docStatus).every((s) => s === "saved");
    for (let waited = 0; !settled() && waited < 1500; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!settled()) throw new Error("有文件還有未能儲存的變更，請先處理後再重新命名。");
  };

  let noticeKey = 0;

  /** Show what a change did, with the way to take it back while that is possible. */
  const notify = (notice: Omit<ChangeNotice, "key">) => set({ notice: { ...notice, key: ++noticeKey } });

  /** Lines about documents whose links could not be written. */
  const failedNotes = (failed: string[]) =>
    failed.length > 0 ? [`有 ${failed.length} 份文件的連結無法更新：${failed.map((p) => basename(p)).join("、")}`] : [];

  /** Say what a rename did, and offer to take it back. */
  const reportRename = (result: Changed) => {
    notify({
      title: `已重新命名為「${basename(result.path).replace(/\.(md|markdown)$/i, "")}」。${updatedText(result.updated)}`,
      updated: result.updated,
      notes: failedNotes(result.failed),
      changeId: result.changeId,
      trashed: false,
    });
  };

  /**
   * Tabs, expanded folders and the tree follow documents and folders that
   * moved, in the order they moved. Editors keep their undo history.
   */
  const followMoves = (moves: [string, string][]) => {
    if (moves.length === 0) return;
    let layout = get().layout;
    let expanded = new Set(get().expanded);
    for (const [from, to] of moves) {
      for (const tab of openPaths(layout)) if (isInside(tab, from)) gone.add(tab);
      layout = renameLayoutFolder(layout, from, to);
      expanded = new Set([...expanded].map((p) => movedPath(p, from, to) ?? p));
    }
    setLayout(layout, { expanded });
    persistUi();
  };

  const fail = (e: unknown) => set({ error: errorMessage(e) });

  /** The one place the tab layout changes, so what is derived from it follows. */
  const setLayout = (layout: Layout, extra: Partial<State> = {}) => {
    set({
      layout,
      tabs: openPaths(layout),
      activePath: focusedTab(layout)?.path ?? null,
      ...extra,
    });
  };

  /** Show a workspace: its tree, expanded folders and (optionally) its tabs. */
  const showWorkspace = async (config: AppConfig, restoreTabs: boolean) => {
    const ws = activeWorkspace(config);
    set({
      config,
      expanded: new Set(ws?.expanded ?? []),
      tree: [],
      layout: EMPTY_LAYOUT,
      tabs: [],
      activePath: null,
      docStatus: {},
      creatingIn: null,
      renaming: null,
    });
    await get().reloadTree();
    if (!restoreTabs || !ws || get().config.activeWorkspaceId !== ws.id) return;

    // Only files that still exist come back; use the tree's spelling of each path.
    const tree = get().tree;
    const spelled = (path: string | null | undefined) =>
      path ? (isView(path) ? (ws.topic ? path : null) : (findFile(tree, path)?.node.path ?? null)) : null;
    const group = (paths: string[], shown: string | null) => {
      const tabs: Tab[] = [];
      for (const path of [...paths, ...(shown ? [shown] : [])]) {
        const found = spelled(path);
        if (found && !tabs.some((t) => t.path === found)) tabs.push({ id: newTabId(), path: found });
      }
      const active = tabs.find((t) => t.path === spelled(shown)) ?? tabs[tabs.length - 1];
      return { tabs, active: active?.id ?? null };
    };
    const left = group(ws.openFiles ?? [], ws.lastOpenedFile);
    const rightFiles = ws.rightFiles ?? [];
    // Without a right group there is nothing beside the left one.
    const right = group(rightFiles, rightFiles.length > 0 ? ws.besideFile : null);
    const restored: Layout =
      left.tabs.length === 0
        ? { left: right.tabs, right: [], activeLeft: right.active, activeRight: null, focus: "left" }
        : {
            left: left.tabs,
            right: right.tabs,
            activeLeft: left.active,
            activeRight: right.active,
            focus: right.tabs.length > 0 && ws.activeSide === "right" ? "right" : "left",
          };
    setLayout(restored);
  };

  /** Save the document being left right away rather than on its timer. */
  const leave = (path: string | null) => {
    if (path !== null) void flushDocs([path]);
  };

  /** Show a document in the focused group, opening a tab there if it has none. */
  const showTab = (path: string) => {
    const { layout, activePath } = get();
    leave(activePath);
    // Use the spelling of a tab the document already has.
    const known = allTabs(layout).find((t) => samePath(t.path, path))?.path ?? path;
    setLayout(openIn(layout, known, newTabId()));
    persistUi();
  };

  const idsOf = (paths: string[]) =>
    allTabs(get().layout)
      .filter((t) => paths.includes(t.path))
      .map((t) => t.id);

  /** Drop tabs without saving them; callers flush first when that matters. */
  const dropTabs = (ids: string[]) => {
    const { layout, docStatus } = get();
    const status = { ...docStatus };
    for (const id of ids) delete status[id];
    setLayout(closeLayoutTabs(layout, ids), { docStatus: status });
    persistUi();
  };

  return {
    ready: false,
    config: { workspaces: [], activeWorkspaceId: null, sidebarCollapsed: false, theme: "", splitRatio: 0, contentWidth: "", terminalOpen: false, terminalSize: null },
    tree: [],
    treeLoading: false,
    expanded: new Set(),
    layout: EMPTY_LAYOUT,
    tabs: [],
    activePath: null,

    openBeside(id) {
      const { layout, activePath } = get();
      const next = openLayoutBeside(layout, id, newTabId());
      if (next === layout) return;
      leave(activePath);
      setLayout(next);
      persistUi();
    },

    moveToOther(id) {
      const found = findTab(get().layout, id);
      if (!found) return;
      const side = otherSide(found.side);
      get().moveTab(id, side, tabsOf(get().layout, side).length);
    },

    async joinGroups() {
      const { layout } = get();
      if (!isSplit(layout)) return;
      // The right group's copies of left tabs go away; save what they hold.
      await flushTabs(layout.right.map((t) => t.id));
      const next = joinLayoutGroups(get().layout);
      const kept = new Set(allTabs(next).map((t) => t.id));
      const status = { ...get().docStatus };
      for (const id of Object.keys(status)) if (!kept.has(id)) delete status[id];
      setLayout(next, { docStatus: status });
      persistUi();
    },

    comparing: false,

    setComparing(on) {
      if (get().comparing !== on) set({ comparing: on });
    },

    dropSide: null,

    setDropSide(side) {
      if (get().dropSide !== side) set({ dropSide: side });
    },

    setSplitRatio(ratio) {
      const { config } = get();
      const splitRatio = clampSplit(ratio);
      set({ config: { ...config, splitRatio } });
      api.setSplitRatio(splitRatio).catch(() => {});
    },
    docStatus: {},
    error: null,

    async init() {
      // React StrictMode runs effects twice in development.
      if (initStarted) return;
      initStarted = true;
      try {
        const config = await api.getConfig();
        await showWorkspace(config, true);
        const startup = await api.getStartupFile();
        if (startup) await get().openExternal(startup);
      } catch (e) {
        fail(e);
      } finally {
        set({ ready: true });
      }
    },

    async reloadTree() {
      const id = get().config.activeWorkspaceId;
      if (!id) {
        set({ tree: [], treeLoading: false });
        return;
      }
      set({ treeLoading: true });
      try {
        const tree = await api.scanTree(id);
        // Ignore the answer if the user switched workspace meanwhile.
        if (get().config.activeWorkspaceId === id) set({ tree, treeLoading: false });
      } catch (e) {
        if (get().config.activeWorkspaceId === id) set({ treeLoading: false });
        fail(e);
      }
    },

    async openFile(path) {
      showTab(path);
    },

    pendingAnchor: null,

    clearAnchor() {
      set({ pendingAnchor: null });
    },

    pendingText: null,

    openAt(path, text) {
      showTab(path);
      set({ pendingText: { path, text } });
    },

    clearText() {
      set({ pendingText: null });
    },

    async openLink(from, href) {
      const target = classifyLink(href, from);
      if (target.kind === "web") {
        await api.openUrl(target.url).catch(fail);
        return;
      }
      if (target.kind === "anchor") {
        set({ pendingAnchor: { path: from, anchor: target.anchor } });
        return;
      }
      if (target.kind === "unsupported") {
        set({ error: "無法開啟這個連結。" });
        return;
      }
      const name = basename(target.path);
      if (!isMarkdownPath(target.path)) {
        set({ error: `「${name}」不是 Markdown 文件，無法在這裡開啟。` });
        return;
      }
      const ws = activeWorkspace(get().config);
      if (!ws || !ws.folders.some((f) => isInside(target.path, f))) {
        set({ error: `「${name}」不在目前的 workspace 內，無法開啟。` });
        return;
      }
      let found = findFile(get().tree, target.path);
      if (!found) {
        // The file may have been created a moment ago.
        await get().reloadTree();
        found = findFile(get().tree, target.path);
      }
      if (!found) {
        set({ error: `找不到「${name}」。` });
        return;
      }
      const expanded = new Set(get().expanded);
      for (const dir of found.ancestors) expanded.add(dir.path);
      set({ expanded });
      showTab(found.node.path);
      if (target.anchor) set({ pendingAnchor: { path: found.node.path, anchor: target.anchor } });
    },

    async openExternal(path) {
      const { config } = get();
      const owner = config.workspaces.find((w) => w.folders.some((f) => isInside(path, f)));
      if (owner && owner.id !== config.activeWorkspaceId) {
        await settle();
        try {
          await showWorkspace(await api.setActiveWorkspace(owner.id), true);
        } catch (e) {
          fail(e);
        }
      }
      const found = findFile(get().tree, path);
      if (found) {
        const expanded = new Set(get().expanded);
        for (const dir of found.ancestors) expanded.add(dir.path);
        set({ expanded });
      }
      showTab(found ? found.node.path : path);
    },

    selectTab(id) {
      const { layout, activePath } = get();
      const next = selectLayoutTab(layout, id);
      if (next === layout) return;
      leave(activePath);
      setLayout(next);
      persistUi();
    },

    async closeTab(id) {
      await get().closeTabs([id]);
    },

    async closeTabs(ids) {
      const closing = allTabs(get().layout)
        .filter((t) => ids.includes(t.id))
        .map((t) => t.id);
      if (closing.length === 0) return;
      await flushTabs(closing);
      dropTabs(closing);
    },

    moveTab(id, side, index) {
      const { layout } = get();
      const next = moveLayoutTab(layout, id, side, index);
      if (next === layout) return;
      // A tab dropped onto a group that has the document already is closed.
      if (!findTab(next, id)) void flushTabs([id]);
      setLayout(next);
      persistUi();
    },

    cycleTab(step) {
      const { layout, activePath } = get();
      const next = cycle(layout, step);
      if (next === layout) return;
      leave(activePath);
      setLayout(next);
      persistUi();
    },

    creatingIn: null,
    creatingKind: "file",

    startCreate(dir, kind = "file") {
      const expanded = new Set(get().expanded);
      expanded.add(dir);
      set({ creatingIn: dir, creatingKind: kind, renaming: null, expanded });
      persistUi();
    },

    cancelCreate() {
      set({ creatingIn: null });
    },

    async createFolder(dir, name) {
      const id = get().config.activeWorkspaceId;
      try {
        const path = await api.createFolder(dir, name);
        if (get().config.activeWorkspaceId !== id) return true;
        // Open it, ready for its first document.
        const expanded = new Set(get().expanded);
        expanded.add(path);
        set({ creatingIn: null, expanded });
        persistUi();
        await get().reloadTree();
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async createFile(dir, name) {
      const id = get().config.activeWorkspaceId;
      try {
        const path = await api.createFile(dir, name);
        if (get().config.activeWorkspaceId !== id) return true;
        set({ creatingIn: null });
        await get().reloadTree();
        showTab(findFile(get().tree, path)?.node.path ?? path);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    renaming: null,

    startRename(path) {
      set({ renaming: path, creatingIn: null });
    },

    cancelRename() {
      set({ renaming: null });
    },

    async renameFile(path, name) {
      const id = get().config.activeWorkspaceId;
      const tab = get().tabs.find((t) => samePath(t, path));
      try {
        // Everything typed so far goes into the files before links in them
        // are updated and the document moves.
        await saveAllFirst();
        const result = await api.renameFile(path, name);
        if (get().config.activeWorkspaceId !== id) return true;
        if (tab && result.path !== tab) {
          // The tab's editor follows the document, keeping its undo history.
          gone.add(tab);
          setLayout(renamePath(get().layout, tab, result.path));
          persistUi();
        }
        set({ renaming: null });
        if (result.changeId) reportRename(result);
        await get().reloadTree();
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async renameFolder(path, name) {
      const id = get().config.activeWorkspaceId;
      try {
        await saveAllFirst();
        const result = await api.renameFolder(path, name);
        if (get().config.activeWorkspaceId !== id) return true;
        followMoves(result.moves);
        set({ renaming: null });
        if (result.changeId) reportRename(result);
        await get().reloadTree();
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async deleteFolder(path) {
      const id = get().config.activeWorkspaceId;
      const inside = get().tabs.filter((t) => isInside(t, path));
      // What was typed is saved first, so it is in the recycle bin too.
      await flushDocs(inside);
      for (const tab of inside) gone.add(tab);
      try {
        await api.deleteFolder(path);
      } catch (e) {
        for (const tab of inside) gone.delete(tab);
        fail(e);
        return;
      }
      if (get().config.activeWorkspaceId !== id) return;
      dropTabs(idsOf(inside));
      const expanded = new Set([...get().expanded].filter((p) => !isInside(p, path)));
      set({ expanded });
      persistUi();
      await get().reloadTree();
    },

    async deleteFile(path) {
      const id = get().config.activeWorkspaceId;
      const tab = get().tabs.find((t) => samePath(t, path));
      // Unsaved edits to a file being deleted are dropped, not written back.
      if (tab) gone.add(tab);
      try {
        await api.deleteFile(path);
      } catch (e) {
        if (tab) gone.delete(tab);
        fail(e);
        return;
      }
      if (get().config.activeWorkspaceId !== id) return;
      if (tab) dropTabs(idsOf([tab]));
      await get().reloadTree();
    },

    toggleExpanded(path) {
      const expanded = new Set(get().expanded);
      if (!expanded.delete(path)) expanded.add(path);
      set({ expanded });
      persistUi();
    },

    async switchWorkspace(id) {
      if (id === get().config.activeWorkspaceId) return;
      await settle();
      try {
        await showWorkspace(await api.setActiveWorkspace(id), true);
      } catch (e) {
        fail(e);
      }
    },

    async createWorkspace(name) {
      await settle();
      try {
        await showWorkspace(await api.createWorkspace(name), false);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async createTopic(topic) {
      await settle();
      try {
        const { config, map } = await api.createTopic(topic);
        await showWorkspace(config, false);
        const folder = activeWorkspace(config)?.topic;
        if (folder) {
          set({ expanded: new Set([...get().expanded, folder]) });
          persistUi();
        }
        // The overview is among the first tabs; the map is the one shown.
        showTab(OVERVIEW);
        showTab(findFile(get().tree, map)?.node.path ?? map);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async renameWorkspace(id, name) {
      try {
        // Keep UI state that has not reached the backend yet.
        await settle();
        const config = await api.renameWorkspace(id, name);
        set({ config });
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    async deleteWorkspace(id) {
      const wasActive = get().config.activeWorkspaceId === id;
      if (wasActive) await settle();
      try {
        const config = await api.deleteWorkspace(id);
        if (wasActive) await showWorkspace(config, true);
        else set({ config });
      } catch (e) {
        fail(e);
      }
    },

    async addFolder(path) {
      const id = get().config.activeWorkspaceId;
      if (!id) return;
      try {
        await settle();
        const config = await api.addFolder(id, path);
        const folders = activeWorkspace(config)?.folders ?? [];
        const added = folders[folders.length - 1];
        const expanded = new Set(get().expanded);
        if (added) expanded.add(added);
        set({ config, expanded });
        persistUi();
        await get().reloadTree();
      } catch (e) {
        fail(e);
      }
    },

    async removeFolder(path) {
      const id = get().config.activeWorkspaceId;
      if (!id) return;
      // Documents in the folder can no longer be saved once it is removed.
      // Without its topic folder the workspace is no longer a learning topic,
      // so the topic's views close too.
      const wasTopic = samePath(activeWorkspace(get().config)?.topic ?? "", path);
      const closing = get().tabs.filter((t) => isInside(t, path) || (wasTopic && isView(t)));
      await flushDocs(closing);
      await settle();
      try {
        const config = await api.removeFolder(id, path);
        set({ config });
        dropTabs(idsOf(closing));
        await get().reloadTree();
      } catch (e) {
        fail(e);
      }
    },

    toggleSidebar() {
      const { config } = get();
      const sidebarCollapsed = !config.sidebarCollapsed;
      set({ config: { ...config, sidebarCollapsed } });
      api.setSidebarCollapsed(sidebarCollapsed).catch(() => {});
    },

    setTheme(theme) {
      const { config } = get();
      set({ config: { ...config, theme } });
      api.setTheme(theme).catch(fail);
    },

    setContentWidth(width) {
      const { config } = get();
      set({ config: { ...config, contentWidth: width } });
      api.setContentWidth(width).catch(fail);
    },

    setTerminal(open, size) {
      const { config } = get();
      const terminalSize = size ?? config.terminalSize ?? null;
      set({ config: { ...config, terminalOpen: open, terminalSize } });
      api.setTerminalState(open, terminalSize).catch(() => {});
    },

    setError(message) {
      set({ error: message });
    },

    setDocStatus(id, status) {
      const docStatus = { ...get().docStatus };
      if (status === null) {
        if (!(id in docStatus)) return;
        delete docStatus[id];
      } else if (docStatus[id] === status) return;
      else docStatus[id] = status;
      set({ docStatus });
    },

    flushAll() {
      return flushDocs();
    },

    notice: null,

    dismissNotice() {
      set({ notice: null });
    },

    async undoChange(changeId) {
      const id = get().config.activeWorkspaceId;
      set({ notice: null });
      try {
        await saveAllFirst();
        const result = await api.undoChange(changeId);
        if (get().config.activeWorkspaceId !== id) return;
        followMoves(result.moves);
        notify({
          title: `已復原。${result.problems.length > 0 ? "有些項目無法復原，見明細。" : ""}`,
          updated: result.updated,
          notes: [...result.problems, ...failedNotes(result.failed)],
          changeId: null,
          trashed: false,
        });
        await get().reloadTree();
      } catch (e) {
        fail(e);
      }
    },

    plan: null,

    async checkPlan() {
      const id = get().config.activeWorkspaceId;
      if (!id) return;
      let stamp: string | null;
      try {
        stamp = await api.planStamp(id);
      } catch {
        return;
      }
      const shown = get().plan;
      if (stamp === (shown?.stamp ?? null) || get().config.activeWorkspaceId !== id) return;
      if (stamp === null) {
        set({ plan: null });
        return;
      }
      try {
        const plan = await api.planRead(id);
        if (get().config.activeWorkspaceId === id) set({ plan });
      } catch (e) {
        fail(e);
      }
    },

    async applyPlan(selected) {
      const id = get().config.activeWorkspaceId;
      const plan = get().plan;
      if (!id || !plan) return null;
      try {
        await saveAllFirst();
        // Documents that will be deleted are saved, then their tabs close.
        const deleting = plan.items.filter((item, i) => selected[i] && item.op === "delete").map((item) => item.path);
        const result = await api.planApply(id, plan.stamp, selected);
        set({ plan: null });
        if (get().config.activeWorkspaceId !== id) return result;
        const deleted = new Set([...deleting, ...result.deleted]);
        const closing = get().tabs.filter((t) => [...deleted].some((d) => isInside(t, d)));
        for (const tab of closing) gone.add(tab);
        dropTabs(idsOf(closing));
        followMoves(result.moves);
        const notes = [
          ...result.skipped.map(([i, why]) => `略過第 ${i + 1} 項（${why}）`),
          ...failedNotes(result.failed),
        ];
        notify({
          title: planTitle(result),
          updated: result.updated,
          notes,
          changeId: result.changeId,
          trashed: result.deleted.length > 0,
        });
        await get().reloadTree();
        return result;
      } catch (e) {
        fail(e);
        // A plan rewritten meanwhile is shown again, from the start.
        set({ plan: null });
        void get().checkPlan();
        return null;
      }
    },

    async dismissPlan() {
      const id = get().config.activeWorkspaceId;
      set({ plan: null });
      if (id) await api.planDismiss(id).catch(fail);
    },
  };
});
