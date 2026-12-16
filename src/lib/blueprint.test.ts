import { describe, expect, it } from "vitest";
import { edgeLine, flowKinds, layout, litAt, parseBlueprint, parseDiagram, skeleton, valuesAt } from "./blueprint";

const DOC = `---
類型: 藍圖
概念: 一個請求的旅程
預估時間: 8 分鐘
撰寫: agent
---

# 一個請求的旅程

從按下 Enter 到看到網頁。

## 你將學到

- [ ] 請求經過哪些地方
- [x] 每一步都要花時間

## 1. 你輸入網址

瀏覽器準備發出請求。

> 關鍵概念：一切從 [URL](../概念/URL.md) 開始。

## 2. DNS 查詢

瀏覽器問 DNS 伺服器位址。

\`\`\`text
不是圖
\`\`\`

## 圖

\`\`\`blueprint
元件:
  - 你: 人 @ 1,2
  - 瀏覽器: 電腦 @ 2,2
  - DNS: 雲 @ 3,1
連線:
  - 你 -- 瀏覽器
  - 瀏覽器 -- DNS
總計: 總時間
步驟 1:
  亮起: 你, 瀏覽器, 你 -- 瀏覽器
步驟 2:
  亮起: DNS, 瀏覽器 -- DNS
  流動: 瀏覽器 -> DNS (請求)
  流動: DNS -> 瀏覽器 (回應)
  數值: DNS 查詢 = 20 ms
\`\`\`
`;

describe("parseBlueprint", () => {
  it("reads the article and the diagram", () => {
    const b = parseBlueprint(DOC);
    expect(b.title).toBe("一個請求的旅程");
    expect(b.intro).toBe("從按下 Enter 到看到網頁。");
    expect(b.time).toBe("8 分鐘");
    expect(b.goals).toEqual([{ text: "請求經過哪些地方", done: false }, { text: "每一步都要花時間", done: true }]);
    expect(b.steps.map((s) => s.title)).toEqual(["你輸入網址", "DNS 查詢"]);
    expect(b.steps[0].keyConcept).toBe("一切從 [URL](../概念/URL.md) 開始。");
    expect(b.steps[0].text).toBe("瀏覽器準備發出請求。");
    expect(b.steps[1].text).toContain("不是圖");
    expect(b.problems).toEqual([]);
    expect(b.diagram?.parts.map((p) => p.name)).toEqual(["你", "瀏覽器", "DNS"]);
  });

  it("still gives the steps when there is no diagram", () => {
    const b = parseBlueprint(skeleton("TCP 三次握手", "../概念/TCP 三次握手.md", "2026-12-16"));
    expect(b.steps).toHaveLength(3);
    expect(b.diagram).toBeNull();
    expect(b.problems[0]).toContain("還沒有圖");
  });
});

describe("the diagram", () => {
  const { diagram } = parseDiagram(parseBlueprint(DOC).diagram ? DOC.split("```blueprint\n")[1].split("```")[0] : "");

  it("lights up step by step", () => {
    const one = litAt(diagram, 1);
    expect([...one.lit].sort()).toEqual(["你", "你 -- 瀏覽器", "瀏覽器"].sort());
    const two = litAt(diagram, 2);
    expect([...two.fresh].sort()).toEqual(["DNS", "DNS -- 瀏覽器"].sort());
    expect(two.lit.has("你")).toBe(true);
  });

  it("adds up values as they come", () => {
    expect(valuesAt(diagram, 1)).toEqual({ cards: [{ item: "DNS 查詢", text: null }], total: null });
    expect(valuesAt(diagram, 2)).toEqual({ cards: [{ item: "DNS 查詢", text: "20 ms" }], total: "20 ms" });
    expect(flowKinds(diagram)).toEqual(["請求", "回應"]);
  });

  it("explains what is wrong and keeps the rest", () => {
    const { diagram: d, problems } = parseDiagram("元件:\n  - A: 火箭\n  - B: 人\n連線:\n  - A -- C\n步驟 1:\n  亮起: Z\n  流動: A -> B\n  奇怪: 1\n亂寫\n");
    expect(d.parts.map((p) => p.icon)).toEqual(["文字", "人"]);
    expect(problems.join("\n")).toMatch(/火箭/);
    expect(problems.join("\n")).toMatch(/「C」不是元件/);
    expect(problems.join("\n")).toMatch(/亮起的「Z」/);
    expect(problems.join("\n")).toMatch(/只能寫/);
    expect(problems.join("\n")).toMatch(/看不懂「亂寫」/);
    expect(problems.join("\n")).toMatch(/之間沒有連線/);
  });

  it("never puts two cards in one place", () => {
    const { placed } = layout([
      { name: "a", icon: "人", col: 1, row: 1 },
      { name: "b", icon: "人", col: 1, row: 1 },
      { name: "c", icon: "人", col: null, row: null },
    ]);
    const places = placed.map((p) => `${p.col},${p.row}`);
    expect(new Set(places).size).toBe(3);
    const line = edgeLine(placed[0], placed[1]);
    expect(line.x1).toBeGreaterThan(placed[0].x);
    expect(line.x2).toBeLessThan(placed[1].x + 132);
  });
});
