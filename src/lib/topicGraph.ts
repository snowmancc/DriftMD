/**
 * The topic map: the topic broken down into a tree (topic → concept index
 * groups → concepts, deeper through each note's 上層概念), with the notes'
 * 關係 drawn across it. Everything comes from the files; the changes made on
 * the map are written back as note properties and concept index lines.
 */
import { section, type Concept, type RelationType, type TopicData } from "./topicData";

export const UNSORTED = "未分類";

export interface GraphNode {
  id: string;
  kind: "topic" | "group" | "concept";
  label: string;
  concept: Concept | null;
  children: GraphNode[];
  /** Its 上層概念 names a concept that is not there. */
  lostParent: boolean;
}

const key = (name: string) => name.trim().toLowerCase();

/** The tree. A 上層概念 that loops back, or names nothing, is ignored. */
export function buildTree(topicName: string, data: TopicData): GraphNode {
  const byName = new Map(data.concepts.map((c) => [key(c.name), c]));
  const parentOf = (c: Concept): Concept | null => {
    if (!c.parent) return null;
    const parent = byName.get(key(c.parent));
    if (!parent || parent === c) return null;
    // Walk up: a loop means no parent.
    const seen = new Set([c]);
    for (let p: Concept | null = parent; p; p = p.parent ? (byName.get(key(p.parent)) ?? null) : null) {
      if (seen.has(p)) return null;
      seen.add(p);
    }
    return parent;
  };
  const nodes = new Map<Concept, GraphNode>(
    data.concepts.map((c) => [
      c,
      {
        id: `c:${c.path}`,
        kind: "concept",
        label: c.name,
        concept: c,
        children: [],
        lostParent: Boolean(c.parent) && !byName.has(key(c.parent)),
      },
    ]),
  );
  const groups = new Map<string, GraphNode>();
  const group = (name: string) => {
    let g = groups.get(name);
    if (!g) {
      g = { id: `g:${name}`, kind: "group", label: name, concept: null, children: [], lostParent: false };
      groups.set(name, g);
    }
    return g;
  };
  for (const name of data.groups) group(name);
  const sorted = [...data.concepts].sort(
    (a, b) => a.order - b.order || a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
  for (const c of sorted) {
    const parent = parentOf(c);
    if (parent) nodes.get(parent)!.children.push(nodes.get(c)!);
    else group(c.group || UNSORTED).children.push(nodes.get(c)!);
  }
  const children = [...groups.values()].filter((g) => g.children.length > 0 || data.groups.includes(g.label));
  // 未分類 last.
  children.sort((a, b) => Number(a.label === UNSORTED) - Number(b.label === UNSORTED));
  return { id: "topic", kind: "topic", label: topicName, concept: null, children, lostParent: false };
}

/** Beyond this many concepts, the map first opens with the deeper levels folded. */
export const MANY_CONCEPTS = 50;

/**
 * What is folded the first time a topic's map opens: nothing, or, for a
 * topic of many concepts, every concept right under a group that has
 * concepts under it, so only the groups' first level shows.
 */
export function firstFolded(tree: GraphNode, concepts: number): string[] {
  if (concepts <= MANY_CONCEPTS) return [];
  return tree.children.flatMap((group) => group.children.filter((c) => c.children.length > 0).map((c) => c.id));
}

export interface Placed {
  node: GraphNode;
  x: number;
  y: number;
  depth: number;
  /** It has children that are folded away. */
  folded: boolean;
}

export const NODE_W = 150;
export const NODE_H = 36;
const COL = NODE_W + 70;
const ROW = NODE_H + 14;

/**
 * A left-to-right tree: each node in its depth's column, centered on its
 * children; leaves one row apart. Folded branches take one row.
 */
export function layoutTree(root: GraphNode, folded: Set<string>): { placed: Placed[]; width: number; height: number } {
  const placed: Placed[] = [];
  let row = 0;
  let maxDepth = 0;
  const visit = (node: GraphNode, depth: number): number => {
    maxDepth = Math.max(maxDepth, depth);
    const closed = folded.has(node.id) && node.children.length > 0;
    let y: number;
    if (node.children.length === 0 || closed) {
      y = row * ROW;
      row += 1;
    } else {
      const ys = node.children.map((child) => visit(child, depth + 1));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    }
    placed.push({ node, x: depth * COL, y, depth, folded: closed });
    return y;
  };
  visit(root, 0);
  const pad = 24;
  for (const p of placed) {
    p.x += pad;
    p.y += pad;
  }
  return { placed, width: (maxDepth + 1) * COL + pad * 2, height: Math.max(row, 1) * ROW + pad * 2 };
}

/** Whether a line of the concept index links to the concept at `conceptLink`. */
function pointsTo(line: string, conceptLink: string): boolean {
  const target = decodeURIComponent(conceptLink).toLowerCase().replace(/^\.\//, "");
  return [...line.matchAll(/\]\(<?([^)>\s]+)>?\)/g)].some((m) => {
    try {
      return decodeURIComponent(m[1]).replace(/^\.\//, "").toLowerCase() === target;
    } catch {
      return false;
    }
  });
}

/** The concept index without the concept's line; the rest stays as it is. */
export function removeFromIndex(body: string, conceptLink: string): string {
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^##\s+概念索引\s*$/.test(l));
  if (start < 0) return body;
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  if (end < 0) end = lines.length;
  const at = lines.findIndex((l, i) => i > start && i < end && /^\s*[-*+]\s/.test(l) && pointsTo(l, conceptLink));
  if (at < 0) return body;
  lines.splice(at, 1);
  return lines.join(eol);
}

/** Concept index edits: move a concept's line to a group (created if new). */
export function moveInIndex(body: string, conceptLink: string, conceptName: string, group: string): string {
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => /^##\s+概念索引\s*$/.test(l));
  const item = `- [${conceptName}](${conceptLink})`;
  if (start < 0) {
    // No index yet: add one at the end.
    const out = [...lines];
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push("", "## 概念索引", "", `### ${group}`, "", item, "");
    return out.join(eol);
  }
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  if (end < 0) end = lines.length;
  const pointsHere = (line: string) => pointsTo(line, conceptLink);
  // Drop the concept's current line.
  const inside = lines.slice(start + 1, end).filter((l) => !(/^\s*[-*+]\s/.test(l) && pointsHere(l)));
  const heading = inside.findIndex((l) => /^#{3,6}\s+/.test(l) && l.replace(/^#{3,6}\s+/, "").trim() === group);
  if (heading >= 0) {
    // After the group's last item.
    let at = heading + 1;
    while (at < inside.length && !/^#{3,6}\s/.test(inside[at])) at++;
    while (at > heading + 1 && inside[at - 1].trim() === "") at--;
    inside.splice(at, 0, item);
  } else {
    while (inside.length && inside[inside.length - 1].trim() === "") inside.pop();
    // The placeholder sentence of a new map goes once there are groups.
    const kept = inside.filter((l) => !l.startsWith("這裡列出所有概念筆記的連結"));
    while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
    inside.length = 0;
    inside.push(...kept);
    if (inside.length && inside[0].trim() !== "") inside.unshift("");
    inside.push("", `### ${group}`, "", item, "");
  }
  if (inside[0]?.trim() !== "") inside.unshift("");
  return [...lines.slice(0, start + 1), ...inside, ...lines.slice(end)].join(eol);
}

/** Whether the concept index already lists a link to this concept. */
export function listedInIndex(body: string, conceptLink: string): boolean {
  return section(body, "概念索引").includes(conceptLink);
}

export const RELATION_STYLE: Record<RelationType, { dash: string; label: string }> = {
  前置知識: { dash: "", label: "前置知識（箭頭指向需要它的概念）" },
  對比: { dash: "6 4", label: "對比" },
  相關: { dash: "2 4", label: "相關" },
};
