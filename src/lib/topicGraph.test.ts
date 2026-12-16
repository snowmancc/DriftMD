import { describe, expect, it } from "vitest";
import type { Concept, TopicData } from "./topicData";
import { buildTree, firstFolded, layoutTree, moveInIndex, MANY_CONCEPTS, type GraphNode } from "./topicGraph";

const concept = (name: string, extra: Partial<Concept> = {}): Concept => ({
  path: `C:\\t\\概念\\${name}.md`,
  name,
  maturity: "種子",
  author: "自己",
  checked: "",
  parent: "",
  relations: [],
  group: "",
  order: Number.MAX_SAFE_INTEGER,
  summary: "",
  blueprint: null,
  ...extra,
});

const shape = (node: GraphNode): unknown =>
  node.children.length ? { [node.label]: node.children.map(shape) } : node.label;

describe("buildTree", () => {
  it("hangs concepts under groups and under their 上層概念", () => {
    const data: TopicData = {
      groups: ["基礎", "儲存"],
      questions: [],
      journal: [],
      concepts: [
        concept("快取", { group: "基礎", order: 0 }),
        concept("CDN", { group: "基礎", order: 1, parent: "快取" }),
        concept("失效", { parent: "快取" }),
        concept("孤兒"),
        concept("迷路", { parent: "不存在" }),
        concept("甲", { parent: "乙" }),
        concept("乙", { parent: "甲" }),
      ],
    };
    const tree = buildTree("系統設計", data);
    const [basics, storage, unsorted] = tree.children;
    expect(shape(basics)).toEqual({ 基礎: [{ 快取: ["CDN", "失效"] }] });
    expect(storage.label).toBe("儲存");
    // A loop or a parent that is not there leaves the concept unsorted.
    expect(unsorted.children.map((n) => n.label).sort()).toEqual(["乙", "孤兒", "甲", "迷路"].sort());
    const lost = tree.children[2].children.find((n) => n.label === "迷路");
    expect(lost?.lostParent).toBe(true);
  });

  it("lays the tree out left to right, folded branches in one row", () => {
    const data: TopicData = { groups: [], questions: [], journal: [], concepts: [concept("A"), concept("B", { parent: "A" }), concept("C", { parent: "A" })] };
    const tree = buildTree("T", data);
    const open = layoutTree(tree, new Set());
    const a = open.placed.find((p) => p.node.label === "A")!;
    const b = open.placed.find((p) => p.node.label === "B")!;
    const c = open.placed.find((p) => p.node.label === "C")!;
    expect(b.x).toBeGreaterThan(a.x);
    expect(a.y).toBe((b.y + c.y) / 2);
    const folded = layoutTree(tree, new Set([a.node.id]));
    expect(folded.placed.some((p) => p.node.label === "B")).toBe(false);
    expect(folded.placed.find((p) => p.node.label === "A")!.folded).toBe(true);
  });
});

describe("moveInIndex", () => {
  const body = "# T\n\n## 概念索引\n\n### 基礎\n\n- [快取](概念/快取.md)\n- [CDN](概念/CDN.md)\n\n### 儲存\n\n- [索引](概念/索引.md)\n\n## 待解問題\n\n- [ ] 問題\n";
  it("moves a concept's line to another group", () => {
    expect(moveInIndex(body, "概念/CDN.md", "CDN", "儲存")).toBe(
      "# T\n\n## 概念索引\n\n### 基礎\n\n- [快取](概念/快取.md)\n\n### 儲存\n\n- [索引](概念/索引.md)\n- [CDN](概念/CDN.md)\n\n## 待解問題\n\n- [ ] 問題\n",
    );
  });
  it("adds a new group, and an index if there is none", () => {
    const moved = moveInIndex(body, "概念/新.md", "新", "通訊");
    expect(moved).toContain("- [索引](概念/索引.md)\n\n### 通訊\n\n- [新](概念/新.md)\n\n## 待解問題");
    expect(moveInIndex("# T\n", "概念/a.md", "a", "g")).toBe("# T\n\n## 概念索引\n\n### g\n\n- [a](概念/a.md)\n");
  });
  it("drops the placeholder sentence of a new map", () => {
    const fresh = "# T\n\n## 概念索引\n\n這裡列出所有概念筆記的連結，依子主題分組。\n\n## 待解問題\n";
    expect(moveInIndex(fresh, "概念/a.md", "a", "基礎")).toBe("# T\n\n## 概念索引\n\n### 基礎\n\n- [a](概念/a.md)\n\n## 待解問題\n");
  });
});

describe("firstFolded", () => {
  const many = (n: number) => {
    const concepts = [concept("根", { group: "A" }), concept("子", { parent: "根" }), concept("孫", { parent: "子" }), concept("單", { group: "A" })];
    for (let i = concepts.length; i < n; i++) concepts.push(concept(`c${i}`, { group: "B" }));
    return { concepts, groups: ["A", "B"], questions: [], journal: [] } as TopicData;
  };

  it("folds nothing for a topic of a few concepts", () => {
    const data = many(MANY_CONCEPTS);
    expect(firstFolded(buildTree("t", data), data.concepts.length)).toEqual([]);
  });

  it("shows only the first level under the groups for many concepts", () => {
    const data = many(MANY_CONCEPTS + 1);
    expect(firstFolded(buildTree("t", data), data.concepts.length)).toEqual(["c:C:\\t\\概念\\根.md"]);
  });
});
