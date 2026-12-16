import { describe, expect, it } from "vitest";
import { frontList, frontPairs, frontText, parseFront, readFront, setFront, yamlScalar } from "./frontMatter";

const NOTE = `---
成熟度: 成長中
撰寫: agent
上次檢驗: 2026-12-01
上層概念: "事件迴圈"
標籤: [非同步, "a, b"]
關係:
  - 前置知識: 閉包
  - 對比: 回呼
來源:
  - 網頁一
  - 網頁二
---

# Promise

內容。
`;

describe("readFront", () => {
  it("reads values, lists and pairs", () => {
    const front = readFront(NOTE);
    expect(frontText(front, "成熟度")).toBe("成長中");
    expect(frontText(front, "上層概念")).toBe("事件迴圈");
    expect(frontText(front, "上次檢驗")).toBe("2026-12-01");
    expect(frontList(front, "標籤")).toEqual(["非同步", "a, b"]);
    expect(frontPairs(front, "關係")).toEqual([{ 前置知識: "閉包" }, { 對比: "回呼" }]);
    expect(frontList(front, "來源")).toEqual(["網頁一", "網頁二"]);
    expect(frontText(front, "沒有")).toBe("");
  });

  it("gives nothing for a note without properties", () => {
    expect(readFront("# 標題\n")).toEqual({});
    expect(parseFront("壞掉的 [ 東西\n: :")).toEqual({});
  });

  it("reads pairs with more than one key", () => {
    expect(frontPairs(parseFront("x:\n  - a: 1\n    b: 2\n  - a: 3"), "x")).toEqual([{ a: "1", b: "2" }, { a: "3" }]);
  });
});

describe("setFront", () => {
  it("changes only the property's line", () => {
    const next = setFront(NOTE, "成熟度", "穩固");
    expect(next).toBe(NOTE.replace("成熟度: 成長中", "成熟度: 穩固"));
  });

  it("adds a missing property at the end of the block", () => {
    const next = setFront("---\na: 1\n---\n\n# x\n", "b", "2");
    expect(next).toBe("---\na: 1\nb: 2\n---\n\n# x\n");
  });

  it("gives a note without properties a block, keeping line endings", () => {
    expect(setFront("# x\r\n", "模式", "精熟")).toBe("---\r\n模式: 精熟\r\n---\r\n\r\n# x\r\n");
    expect(setFront("# x\n", "模式", null)).toBe("# x\n");
  });

  it("replaces a whole list, and removes a property", () => {
    const next = setFront(NOTE, "關係", [{ 相關: "微任務" }]);
    expect(next).toContain("關係:\n  - 相關: 微任務\n來源:\n");
    expect(readFront(next)["關係"]).toEqual([{ 相關: "微任務" }]);
    const removed = setFront(NOTE, "關係", null);
    expect(removed).not.toContain("關係");
    expect(removed).toContain("標籤: [非同步, \"a, b\"]\n來源:\n  - 網頁一");
    expect(setFront(NOTE, "關係", [])).toBe(removed);
  });

  it("keeps CRLF and the body as they are", () => {
    const crlf = NOTE.replace(/\n/g, "\r\n");
    expect(setFront(crlf, "撰寫", "自己")).toBe(crlf.replace("撰寫: agent", "撰寫: 自己"));
  });

  it("quotes what YAML would misread", () => {
    expect(yamlScalar("平常")).toBe("平常");
    expect(yamlScalar("[x] y")).toBe('"[x] y"');
    expect(yamlScalar("a: b")).toBe('"a: b"');
    expect(readFront(setFront("# x\n", "k", '"引號": 冒號'))["k"]).toBe('"引號": 冒號');
  });
});
