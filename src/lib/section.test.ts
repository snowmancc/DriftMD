import { describe, expect, it } from "vitest";
import { agentPasteText, sectionName, sectionRange } from "./section";

describe("sectionRange", () => {
  // # A / p / ## B / p / ### C / p / ## D / p / # E / p
  const levels = [1, null, 2, null, 3, null, 2, null, 1, null];

  it("takes a heading and everything under it", () => {
    expect(sectionRange(levels, 2)).toEqual({ start: 2, end: 6, heading: 2 });
    expect(sectionRange(levels, 0)).toEqual({ start: 0, end: 8, heading: 0 });
  });

  it("finds the heading above a block", () => {
    expect(sectionRange(levels, 3)).toEqual({ start: 2, end: 6, heading: 2 });
    expect(sectionRange(levels, 5)).toEqual({ start: 4, end: 6, heading: 4 });
  });

  it("runs to the end of the document after the last heading", () => {
    expect(sectionRange(levels, 9)).toEqual({ start: 8, end: 10, heading: 8 });
  });

  it("takes the part before the first heading", () => {
    expect(sectionRange([null, null, 2, null], 1)).toEqual({ start: 0, end: 2, heading: null });
    expect(sectionRange([null, null], 0)).toEqual({ start: 0, end: 2, heading: null });
  });

  it("keeps the index inside the document", () => {
    expect(sectionRange([1, null], 7)).toEqual({ start: 0, end: 2, heading: 0 });
    expect(sectionRange([1, null], -1)).toEqual({ start: 0, end: 2, heading: 0 });
  });
});

describe("sectionName", () => {
  it("shortens long names", () => {
    expect(sectionName("結論")).toBe("結論");
    expect(sectionName("一二三四五六七八九十一二三四五六七八九十一", 20)).toBe("一二三四五六七八九十一二三四五六七八九十…");
    expect(sectionName("  a\n b ")).toBe("a b");
    expect(sectionName("   ")).toBe("這一段");
  });
});

describe("agentPasteText", () => {
  it("names the file and ends on a new line", () => {
    expect(agentPasteText("C:/notes/a.md", "## 結論\n\n內容\n")).toBe(
      "以下內容摘自 C:/notes/a.md：\n\n## 結論\n\n內容\n\n",
    );
  });
});
