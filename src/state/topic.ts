/**
 * The active learning topic as its map describes it: goal, mode and target
 * date, read from the map's properties and read again whenever the map
 * changes. Also counts changes inside the topic folder, so views built from
 * its files know when to read them again.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage } from "../lib/api";
import { frontText, readFront, setFront } from "../lib/frontMatter";
import { findFile, isInside, samePath } from "../lib/paths";
import { isLearningMode, mapPath, type LearningMode } from "../lib/topic";
import { activeWorkspace, useStore } from "./store";

interface TopicState {
  /** The topic folder, or null when the active workspace is not a learning topic. */
  folder: string | null;
  /** Its map, spelled as in the tree. */
  map: string | null;
  name: string;
  goal: string;
  mode: LearningMode | null;
  targetDate: string;
  /** The map could not be read (moved, deleted). */
  missing: boolean;
  /** Goes up whenever something in the topic folder changes on disk. */
  version: number;
  refresh(): Promise<void>;
  /** Switch between 精熟 and 探索: only the map's 模式 changes. */
  setMode(mode: LearningMode): Promise<void>;
}

export const useTopic = create<TopicState>((set, get) => ({
  folder: null,
  map: null,
  name: "",
  goal: "",
  mode: null,
  targetDate: "",
  missing: false,
  version: 0,

  async refresh() {
    const { config, tree } = useStore.getState();
    const ws = activeWorkspace(config);
    const folder = ws?.topic ?? null;
    if (!folder) {
      set({ folder: null, map: null, name: "", goal: "", mode: null, targetDate: "", missing: false });
      return;
    }
    const map = findFile(tree, mapPath(folder))?.node.path ?? mapPath(folder);
    try {
      const file = await api.readFile(map);
      // The workspace may have changed while reading.
      if (activeWorkspace(useStore.getState().config)?.topic !== folder) return;
      const front = readFront(file.content);
      const mode = frontText(front, "模式");
      set({
        folder,
        map,
        name: frontText(front, "主題") || ws?.name || "",
        goal: frontText(front, "學習目標"),
        mode: isLearningMode(mode) ? mode : null,
        targetDate: frontText(front, "目標日期"),
        missing: false,
        version: get().version + 1,
      });
    } catch {
      set({ folder, map, name: ws?.name ?? "", goal: "", mode: null, targetDate: "", missing: true });
    }
  },

  async setMode(mode) {
    const { map } = get();
    if (!map || get().mode === mode) return;
    try {
      // What is typed in the map is saved first, so nothing is lost.
      await useStore.getState().flushAll();
      const file = await api.readFile(map);
      const next = setFront(file.content, "模式", mode);
      if (next !== file.content) await api.writeFile(map, next, file.mtime);
      await get().refresh();
    } catch (e) {
      useStore.getState().setError(errorMessage(e));
    }
  },
}));

/** Keeps `useTopic` in step with the active workspace and its files. */
export function TopicWatcher() {
  const id = useStore((s) => s.config.activeWorkspaceId);
  const folder = useStore((s) => activeWorkspace(s.config)?.topic ?? null);
  const treeLoaded = useStore((s) => s.tree.length > 0);

  useEffect(() => {
    void useTopic.getState().refresh();
  }, [id, folder, treeLoaded]);

  useEffect(() => {
    if (!folder) return;
    const touched = (path: string | null) => {
      const topic = useTopic.getState();
      if (path === null || (topic.map && samePath(path, topic.map))) void topic.refresh();
      else if (isInside(path, folder)) useTopic.setState({ version: topic.version + 1 });
    };
    const offFile = listen<{ path: string }>("file-changed", (e) => touched(e.payload.path));
    const offTree = listen("tree-changed", () => touched(null));
    return () => {
      void offFile.then((off) => off());
      void offTree.then((off) => off());
    };
  }, [folder]);

  return null;
}
