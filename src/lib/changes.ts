/**
 * What the notice after a rename, an applied reorganization plan or taking
 * one back says, and the message that tells the agent how its plan went.
 */
import type { PlanApplied, PlanItem, Updated } from "./api";
import { basename } from "./paths";

/** The notice shown after a change to the files. */
export interface ChangeNotice {
  /** Unique per notice, so a new one restarts the time it stays. */
  key: number;
  title: string;
  /** Documents whose links or concept names were updated: the details. */
  updated: Updated[];
  /** Further lines for the details: items skipped, documents not written. */
  notes: string[];
  /** Taking the change back, while it can be; null when it cannot. */
  changeId: string | null;
  /** Shown when the change deleted something: the undo does not bring it back. */
  trashed: boolean;
}

/** "已更新 N 份文件中的連結" (and concept names), or "" when nothing was updated. */
export function updatedText(updated: Updated[]): string {
  if (updated.length === 0) return "";
  const names = updated.some((u) => u.names > 0);
  return `已更新 ${updated.length} 份文件中的${names ? "連結與概念名稱" : "連結"}。`;
}

/** How a document's update reads in the details: "3 個連結、1 個概念名稱". */
export function updateCounts(u: Updated): string {
  const parts: string[] = [];
  if (u.links > 0) parts.push(`${u.links} 個連結`);
  if (u.names > 0) parts.push(`${u.names} 個概念名稱`);
  return parts.join("、");
}

export const OP_LABELS: Record<string, string> = {
  mkdir: "建立資料夾",
  move: "搬移",
  rename: "改名",
  delete: "刪除",
};

/** An item of a plan in one line, for lists and for the agent. */
export function itemLine(item: PlanItem): string {
  const label = OP_LABELS[item.op] ?? item.op;
  if (item.to) return `${label}：${item.path} → ${item.to}`;
  return `${label}：${item.path}`;
}

/** The notice after a plan was applied. */
export function planTitle(result: PlanApplied): string {
  const parts = [`整理計畫已套用：完成 ${result.done.length} 項`];
  if (result.skipped.length > 0) parts.push(`略過 ${result.skipped.length} 項`);
  return `${parts.join("，")}。${updatedText(result.updated)}`;
}

/**
 * What the agent is told after the user applied or cancelled its plan, so it
 * can carry on in the conversation.
 */
export function planReport(
  items: PlanItem[],
  outcome: { applied: PlanApplied; selected: boolean[] } | null,
): string {
  const head = "[DriftMD 整理計畫]";
  if (!outcome) return `${head} 使用者取消了這份整理計畫，沒有任何檔案變動。`;
  const { applied, selected } = outcome;
  const lines = [`${head} 使用者套用了整理計畫：完成 ${applied.done.length} 項。`];
  const unselected = items.map((item, i) => ({ item, i })).filter(({ i }) => !selected[i]);
  if (unselected.length > 0) {
    lines.push("使用者取消勾選、沒有執行的項目：");
    for (const { item, i } of unselected) lines.push(`- 第 ${i + 1} 項 ${itemLine(item)}`);
  }
  if (applied.skipped.length > 0) {
    lines.push("無法執行而略過的項目：");
    for (const [i, why] of applied.skipped) lines.push(`- 第 ${i + 1} 項 ${itemLine(items[i])}（${why}）`);
  }
  if (applied.updated.length > 0) lines.push(`DriftMD 已更新 ${applied.updated.length} 份文件中的連結。`);
  return lines.join("\n");
}

/** Short name of a path for lists. */
export function shortName(path: string): string {
  return basename(path);
}

/**
 * Select or unselect item `i` of a plan. Unselecting also unselects every
 * item that cannot be done without it; selecting also selects what it
 * needs. Returns the new selection and, for items unselected along the way,
 * why.
 */
export function toggleItem(
  items: PlanItem[],
  selected: boolean[],
  i: number,
  on: boolean,
): { selected: boolean[]; because: Record<number, string> } {
  const next = [...selected];
  const because: Record<number, string> = {};
  if (on) {
    const select = (k: number) => {
      if (next[k] || items[k].invalid) return;
      next[k] = true;
      items[k].needs.forEach(select);
    };
    next[i] = false;
    select(i);
    return { selected: next, because };
  }
  next[i] = false;
  let changed = true;
  while (changed) {
    changed = false;
    items.forEach((item, k) => {
      const missing = item.needs.find((n) => !next[n]);
      if (next[k] && missing !== undefined) {
        next[k] = false;
        because[k] = `需要第 ${missing + 1} 項，那一項沒有勾選`;
        changed = true;
      }
    });
  }
  return { selected: next, because };
}
