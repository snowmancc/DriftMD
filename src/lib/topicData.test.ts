import { describe, expect, it } from "vitest";
import type { TreeNode } from "./api";
import { conceptIndex, conceptName, daysUntil, firstParagraph, loadTopic, openQuestions, readConcept } from "./topicData";

const T = "C:\\學習\\系統設計";
const MAP = `---
類型: 學習主題
模式: 探索
---

# 系統設計

## 概念索引

### 基礎

- [快取](概念/快取.md)
- [CDN](./概念/CDN.md)

### 資料與儲存

- [索引](%E6%A6%82%E5%BF%B5/%E7%B4%A2%E5%BC%95.md)

## 待解問題

- [ ] 快取什麼時候會失效？
- [x] CDN 是什麼 → [CDN](概念/CDN.md)
- [ ] 索引為什麼會變慢

## 其他
`;

const file = (path: string): TreeNode => ({ name: path.split("\\").pop()!, path, kind: "file", children: [], missing: false });
const dir = (path: string, children: TreeNode[]): TreeNode => ({ name: path.split("\\").pop()!, path, kind: "dir", children, missing: false });

const FILES: Record<string, string> = {
  [`${T}\\主題地圖.md`]: MAP,
  [`${T}\\概念\\快取.md`]: "---\n成熟度: 成長中\n撰寫: agent\n上次檢驗: 2026-12-01\n關係:\n  - 對比: CDN\n  - 前置知識: 記憶體\n  - 奇怪: x\n---\n\n# 快取\n\n把常用的資料放在**近一點**的地方。\n\n第二段。\n",
  [`${T}\\概念\\CDN.md`]: "---\n成熟度: 穩固\n撰寫: 自己\n上層概念: 快取\n---\n\n# CDN\n",
  [`${T}\\概念\\索引.md`]: "# 索引\n\n沒有屬性。\n",
  [`${T}\\概念\\孤兒.md`]: "---\n成熟度: 很懂\n---\n",
  [`${T}\\學習日誌\\2026-12-14.md`]: "---\n日期: 2026-12-14\n模式: 探索\n---\n\n# 第一輪\n\n認識了快取。\n",
  [`${T}\\學習日誌\\2026-12-15.md`]: "---\n日期: 2026-12-15\n模式: 精熟\n---\n\n考了 CDN。\n",
  [`${T}\\學習日誌\\2026-12-15-2.md`]: "---\n日期: 2026-12-15\n模式: 精熟\n---\n\n第二輪。\n",
  [`${T}\\藍圖\\請求的旅程.md`]: "---\n類型: 藍圖\n概念: 快取\n---\n# x\n",
};
const tree: TreeNode[] = [
  dir(T, [
    dir(`${T}\\概念`, [file(`${T}\\概念\\快取.md`), file(`${T}\\概念\\CDN.md`), file(`${T}\\概念\\索引.md`), file(`${T}\\概念\\孤兒.md`)]),
    dir(`${T}\\學習日誌`, [file(`${T}\\學習日誌\\2026-12-14.md`), file(`${T}\\學習日誌\\2026-12-15.md`), file(`${T}\\學習日誌\\2026-12-15-2.md`)]),
    dir(`${T}\\藍圖`, [file(`${T}\\藍圖\\請求的旅程.md`)]),
    file(`${T}\\主題地圖.md`),
  ]),
];

describe("reading a topic", () => {
  it("finds groups, open questions and summaries", () => {
    const body = MAP.slice(MAP.indexOf("# 系統設計"));
    const index = conceptIndex(`${T}\\主題地圖.md`, body);
    expect(index.groups).toEqual(["基礎", "資料與儲存"]);
    expect([...index.byPath.values()].map((v) => v.order)).toEqual([0, 1, 2]);
    expect(openQuestions(body).map((q) => q.text)).toEqual(["快取什麼時候會失效？", "索引為什麼會變慢"]);
    expect(firstParagraph("# 標題\n\n把 [連結](a.md) 與 **粗體** 留下文字。\n\n第二段")).toBe("把 連結 與 粗體 留下文字。");
  });

  it("reads concept properties, tolerating odd ones", () => {
    const c = readConcept(`${T}\\概念\\快取.md`, FILES[`${T}\\概念\\快取.md`]);
    expect(c).toMatchObject({ name: "快取", maturity: "成長中", author: "agent", checked: "2026-12-01" });
    expect(c.relations).toEqual([{ type: "對比", target: "CDN" }, { type: "前置知識", target: "記憶體" }]);
    expect(readConcept(`${T}\\概念\\孤兒.md`, FILES[`${T}\\概念\\孤兒.md`]).maturity).toBe("");
    expect(readConcept(`${T}\\概念\\x.md`, null).name).toBe("x");
    expect(conceptName("[閉包](閉包.md)")).toBe("閉包");
    expect(conceptName("[[閉包]]")).toBe("閉包");
    expect(conceptName("概念/閉包.md")).toBe("閉包");
  });

  it("puts it all together from the files", async () => {
    const data = await loadTopic(T, tree, async (p) => FILES[p] ?? null);
    const byName = Object.fromEntries(data.concepts.map((c) => [c.name, c]));
    expect(byName["快取"].group).toBe("基礎");
    expect(byName["CDN"].group).toBe("基礎");
    expect(byName["索引"].group).toBe("資料與儲存");
    expect(byName["孤兒"].group).toBe("");
    expect(byName["CDN"].parent).toBe("快取");
    expect(byName["快取"].blueprint).toBe(`${T}\\藍圖\\請求的旅程.md`);
    expect(data.journal.map((j) => j.path.split("\\").pop())).toEqual(["2026-12-15-2.md", "2026-12-15.md", "2026-12-14.md"]);
    expect(data.journal[2].summary).toBe("認識了快取。");
    expect(data.questions).toHaveLength(2);
  });

  it("counts days to a date", () => {
    expect(daysUntil("2026-12-29", "2026-12-15")).toBe(14);
    expect(daysUntil("不是日期", "2026-12-15")).toBeNull();
  });
});
