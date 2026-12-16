import { describe, expect, it } from "vitest";
import type { PlanApplied, PlanItem } from "./api";
import { planReport, planTitle, toggleItem, updatedText } from "./changes";

const item = (op: string, path: string, needs: number[] = [], to: string | null = null): PlanItem => ({
  op,
  path,
  to,
  reason: "",
  isDir: false,
  layout: false,
  needs,
  invalid: null,
});

const items = [
  item("mkdir", "C:\\n\\x"),
  item("move", "C:\\n\\a.md", [0], "C:\\n\\x\\a.md"),
  item("move", "C:\\n\\x\\a.md", [0, 1], "C:\\n\\x\\b.md"),
  item("delete", "C:\\n\\old.md"),
];

describe("toggleItem", () => {
  it("unselects what depends on an item, and says why", () => {
    const { selected, because } = toggleItem(items, [true, true, true, true], 0, false);
    expect(selected).toEqual([false, false, false, true]);
    expect(because[1]).toContain("第 1 項");
    expect(because[2]).toBeDefined();
  });

  it("selects what an item needs", () => {
    expect(toggleItem(items, [false, false, false, false], 2, true).selected).toEqual([true, true, true, false]);
    const invalid = items.map((it, i) => (i === 0 ? { ...it, invalid: "x" } : it));
    expect(toggleItem(invalid, [false, false, false, false], 1, true).selected).toEqual([false, true, false, false]);
  });
});

describe("what is said about a change", () => {
  it("counts documents, and mentions concept names only when some changed", () => {
    expect(updatedText([])).toBe("");
    expect(updatedText([{ path: "a", links: 2, names: 0 }])).toBe("已更新 1 份文件中的連結。");
    expect(updatedText([{ path: "a", links: 0, names: 1 }])).toBe("已更新 1 份文件中的連結與概念名稱。");
  });

  it("tells the agent what was done, left out and skipped", () => {
    const applied: PlanApplied = {
      path: "",
      moves: [],
      updated: [{ path: "a", links: 1, names: 0 }],
      failed: [],
      changeId: "1",
      done: [0, 1],
      skipped: [[3, "找不到要刪除的項目"]],
      deleted: [],
    };
    expect(planTitle(applied)).toBe("整理計畫已套用：完成 2 項，略過 1 項。已更新 1 份文件中的連結。");
    const text = planReport(items, { applied, selected: [true, true, false, true] });
    expect(text.startsWith("[DriftMD 整理計畫] 使用者套用了整理計畫：完成 2 項。")).toBe(true);
    expect(text).toContain("- 第 3 項 搬移：C:\\n\\x\\a.md → C:\\n\\x\\b.md");
    expect(text).toContain("- 第 4 項 刪除：C:\\n\\old.md（找不到要刪除的項目）");
    expect(planReport(items, null)).toContain("取消");
  });
});
