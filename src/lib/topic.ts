/**
 * Learning topics: the fixed layout of a topic folder, which DriftMD and the
 * agent both work by (see the learning loop in the product stories).
 */
import type { Workspace } from "./api";
import { joinPath } from "./paths";

export const MAP_FILE = "主題地圖.md";
export const SOURCES = "來源";
export const CONCEPTS = "概念";
export const JOURNAL = "學習日誌";
export const BLUEPRINTS = "藍圖";

export type LearningMode = "精熟" | "探索";

export const MODE_HINTS: Record<LearningMode, string> = {
  精熟: "有明確目標（考試、學會一項技能）。agent 當教練：考問你、指出錯誤，概念筆記由你自己寫。",
  探索: "想認識一個領域的全貌。agent 當研究助理：蒐集資料、起草筆記，你閱讀、發問、修改。",
};

export function isLearningMode(value: string): value is LearningMode {
  return value === "精熟" || value === "探索";
}

/** The topic folder of a learning topic, or null for an ordinary workspace. */
export function topicFolder(ws: Workspace | null | undefined): string | null {
  return ws?.topic ?? null;
}

export function mapPath(folder: string): string {
  return joinPath(folder, MAP_FILE);
}

/** Today's date where the user is, as YYYY-MM-DD. */
export function today(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
