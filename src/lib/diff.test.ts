import { describe, expect, it } from "vitest";
import { changeStarts, diffLines, diffWithinLine, splitLines, summarize, type DiffRow } from "./diff";

const text = (row: DiffRow, side: "left" | "right") => row[side]?.segments.map((s) => s.text).join("") ?? null;
const shape = (rows: DiffRow[]) => rows.map((r) => `${r.kind}:${text(r, "left") ?? "∅"}|${text(r, "right") ?? "∅"}`);

/** Both documents must be recoverable from the rows, in order. */
function rebuild(rows: DiffRow[], side: "left" | "right") {
  return rows.filter((r) => r[side]).map((r) => text(r, side));
}

describe("splitLines", () => {
  it("ignores a final line break and accepts Windows line endings", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffLines", () => {
  it("reports identical documents as all the same, whatever their line endings", () => {
    const rows = diffLines("a\nb\n", "a\r\nb");
    expect(shape(rows)).toEqual(["same:a|a", "same:b|b"]);
    expect(summarize(rows)).toEqual({ places: 0, changed: 0, removed: 0, added: 0 });
    expect(diffLines("", "")).toEqual([]);
  });

  it("pairs replaced lines and keeps extra ones on their own side", () => {
    const rows = diffLines("title\nold one\nkeep\ngone\nend", "title\nold two\nkeep\nend\nnew\nnewer");
    expect(shape(rows)).toEqual([
      "same:title|title",
      "changed:old one|old two",
      "same:keep|keep",
      "removed:gone|∅",
      "same:end|end",
      "added:∅|new",
      "added:∅|newer",
    ]);
    expect(rows[1].left?.no).toBe(2);
    expect(rows[5].right?.no).toBe(5);
    expect(changeStarts(rows)).toEqual([1, 3, 5]);
    expect(summarize(rows)).toEqual({ places: 3, changed: 1, removed: 1, added: 2 });
  });

  it("handles one side being empty", () => {
    expect(shape(diffLines("", "a\nb"))).toEqual(["added:∅|a", "added:∅|b"]);
    expect(shape(diffLines("a", ""))).toEqual(["removed:a|∅"]);
  });

  it("always lets both documents be read back from the rows", () => {
    const words = ["alpha", "beta", "gamma", "delta", "", "# 標題", "- 項目"];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff);
    for (let round = 0; round < 200; round++) {
      const make = () => Array.from({ length: next() % 12 }, () => words[next() % words.length]);
      const a = make();
      const b = make();
      const rows = diffLines(a.join("\n"), b.join("\n"));
      expect(rebuild(rows, "left")).toEqual(splitLines(a.join("\n")));
      expect(rebuild(rows, "right")).toEqual(splitLines(b.join("\n")));
      for (const row of rows) {
        if (row.kind === "same") expect(text(row, "left")).toBe(text(row, "right"));
        if (row.kind === "changed") expect(text(row, "left")).not.toBe(text(row, "right"));
      }
    }
  });

  it("copes with documents that have nothing in common and with long ones", () => {
    const a = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
    const b = [...a.slice(0, 1500), "inserted", ...a.slice(1500, 2999), "changed last"];
    const rows = diffLines(a.join("\n"), b.join("\n"));
    expect(summarize(rows)).toEqual({ places: 2, changed: 1, removed: 0, added: 1 });
    const far = diffLines(
      Array.from({ length: 5000 }, (_, i) => `a${i}`).join("\n"),
      Array.from({ length: 5000 }, (_, i) => `b${i}`).join("\n"),
    );
    expect(summarize(far)).toEqual({ places: 1, changed: 5000, removed: 0, added: 0 });
  });
});

describe("diffWithinLine", () => {
  it("marks only the part that differs when the lines are alike", () => {
    const [l, r] = diffWithinLine("今天要買牛奶和麵包", "今天要買豆漿和麵包");
    expect(l).toEqual([
      { text: "今天要買", changed: false },
      { text: "牛奶", changed: true },
      { text: "和麵包", changed: false },
    ]);
    expect(r[1]).toEqual({ text: "豆漿", changed: true });
  });

  it("marks the whole line when little is shared", () => {
    expect(diffWithinLine("abcdef", "xyz")).toEqual([
      [{ text: "abcdef", changed: true }],
      [{ text: "xyz", changed: true }],
    ]);
    expect(diffWithinLine("", "x")).toEqual([[], [{ text: "x", changed: true }]]);
  });
});
