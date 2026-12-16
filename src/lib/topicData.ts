/**
 * Everything the topic overview (and the topic map) shows, read from the
 * topic folder's files: the map's properties, concept index and open
 * questions, each concept note's properties, the journal and the blueprints.
 * Nothing is stored anywhere else; a file that cannot be read or has odd
 * properties is still listed, with what could be read.
 */
import type { TreeNode } from "./api";
import { splitDocument } from "./document";
import { frontPairs, frontText, readFront } from "./frontMatter";
import { classifyLink } from "./links";
import { basename, isInside, joinPath, pathKey, samePath } from "./paths";
import { BLUEPRINTS, CONCEPTS, JOURNAL, MAP_FILE } from "./topic";

export const MATURITIES = ["種子", "成長中", "穩固"] as const;
export type Maturity = (typeof MATURITIES)[number];
export const RELATION_TYPES = ["前置知識", "對比", "相關"] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export interface Concept {
  path: string;
  /** The note's file name without its extension. */
  name: string;
  /** Empty when the property is missing or not one of the three. */
  maturity: Maturity | "";
  /** "自己", "agent", or empty. */
  author: string;
  /** YYYY-MM-DD, or empty. */
  checked: string;
  /** Name of the concept this one is part of, or empty. */
  parent: string;
  relations: { type: RelationType; target: string }[];
  /** The concept index group it is listed under, or "" when it is not listed. */
  group: string;
  /** Its place in the concept index; unlisted concepts come after all listed ones. */
  order: number;
  /** The first paragraph of the note. */
  summary: string;
  /** The blueprint that breaks this concept down, if any. */
  blueprint: string | null;
}

export interface Question {
  text: string;
  /** Position among the map's open questions, for finding it again. */
  index: number;
}

export interface JournalEntry {
  path: string;
  date: string;
  mode: string;
  summary: string;
}

export interface TopicData {
  concepts: Concept[];
  /** Group names in the order the concept index lists them. */
  groups: string[];
  questions: Question[];
  /** Newest first. */
  journal: JournalEntry[];
}

export const EMPTY_TOPIC: TopicData = { concepts: [], groups: [], questions: [], journal: [] };

const stripExt = (name: string) => name.replace(/\.(md|markdown)$/i, "");

/** Markdown files under `dir` in the tree. */
export function filesUnder(nodes: TreeNode[], dir: string): string[] {
  const out: string[] = [];
  const walk = (list: TreeNode[]) => {
    for (const node of list) {
      if (node.kind === "file") {
        if (isInside(node.path, dir)) out.push(node.path);
      } else if (isInside(node.path, dir) || isInside(dir, node.path)) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** The text under a `## heading` of the body, up to the next `## `. */
export function section(body: string, heading: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((line) => /^##\s+/.test(line) && line.replace(/^##\s+/, "").trim() === heading);
  if (start < 0) return "";
  const end = lines.findIndex((line, i) => i > start && /^#{1,2}\s+/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join("\n");
}

/** The first paragraph of a body, without its heading, as plain text. */
export function firstParagraph(body: string): string {
  const blocks = body.replace(/\r\n/g, "\n").split(/\n\s*\n/);
  for (const block of blocks) {
    const text = block.trim();
    if (!text || /^#{1,6}\s/.test(text) || text.startsWith("```") || text.startsWith("|")) continue;
    return text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[*_`>]/g, "")
      .replace(/^\s*[-+]\s+(\[[ xX]\]\s+)?/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  return "";
}

/** The concept index: which concept note (by path) is in which group. */
export function conceptIndex(
  mapPath: string,
  body: string,
): { groups: string[]; byPath: Map<string, { group: string; order: number }> } {
  const text = section(body, "概念索引");
  const groups: string[] = [];
  const byPath = new Map<string, { group: string; order: number }>();
  let group = "";
  for (const line of text.split("\n")) {
    const heading = /^#{3,6}\s+(.*)$/.exec(line);
    if (heading) {
      group = heading[1].trim();
      if (!groups.includes(group)) groups.push(group);
      continue;
    }
    for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = classifyLink(match[1].replace(/^<|>$/g, ""), mapPath);
      if (target.kind === "file" && !byPath.has(pathKey(target.path))) {
        byPath.set(pathKey(target.path), { group, order: byPath.size });
      }
    }
  }
  return { groups, byPath };
}

/** The map's questions that are not ticked yet. */
export function openQuestions(body: string): Question[] {
  const out: Question[] = [];
  for (const line of section(body, "待解問題").split("\n")) {
    const item = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (item && item[1] === " ") out.push({ text: item[2].trim(), index: out.length });
  }
  return out;
}

function maturity(value: string): Maturity | "" {
  return (MATURITIES as readonly string[]).includes(value) ? (value as Maturity) : "";
}

/** Reads one concept note's properties and summary. */
export function readConcept(path: string, content: string | null): Omit<Concept, "group" | "order" | "blueprint"> {
  const name = stripExt(basename(path));
  if (content === null) {
    return { path, name, maturity: "", author: "", checked: "", parent: "", relations: [], summary: "" };
  }
  const front = readFront(content);
  const relations: Concept["relations"] = [];
  for (const pair of frontPairs(front, "關係")) {
    for (const [type, target] of Object.entries(pair)) {
      if ((RELATION_TYPES as readonly string[]).includes(type) && target.trim()) {
        relations.push({ type: type as RelationType, target: conceptName(target) });
      }
    }
  }
  return {
    path,
    name,
    maturity: maturity(frontText(front, "成熟度")),
    author: frontText(front, "撰寫"),
    checked: frontText(front, "上次檢驗"),
    parent: conceptName(frontText(front, "上層概念")),
    relations,
    summary: firstParagraph(splitDocument(content).body),
  };
}

/**
 * The concept a property names: a plain name, or (tolerated) a link or a
 * path to the note.
 */
export function conceptName(value: string): string {
  let text = value.trim();
  const link = /^\[([^\]]*)\]\(([^)]*)\)$/.exec(text) ?? /^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/.exec(text);
  if (link) text = link[2] ? decodeSafe(link[2]) : link[1];
  return stripExt(basename(text.replace(/#.*$/, "")));
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export type Reader = (path: string) => Promise<string | null>;

/** Reads the whole topic. */
export async function loadTopic(folder: string, tree: TreeNode[], read: Reader): Promise<TopicData> {
  const all = filesUnder(tree, folder);
  const mapPath = all.find((p) => samePath(p, joinPath(folder, MAP_FILE))) ?? joinPath(folder, MAP_FILE);
  const conceptPaths = all.filter((p) => isInside(p, joinPath(folder, CONCEPTS)));
  const journalPaths = all.filter((p) => isInside(p, joinPath(folder, JOURNAL)));
  const blueprintPaths = all.filter((p) => isInside(p, joinPath(folder, BLUEPRINTS)));

  const [mapText, conceptTexts, journalTexts, blueprintTexts] = await Promise.all([
    read(mapPath),
    Promise.all(conceptPaths.map(read)),
    Promise.all(journalPaths.map(read)),
    Promise.all(blueprintPaths.map(read)),
  ]);

  const body = mapText === null ? "" : splitDocument(mapText).body;
  const index = conceptIndex(mapPath, body);

  const blueprints = new Map<string, string>();
  blueprintPaths.forEach((path, i) => {
    const text = blueprintTexts[i];
    const front = text === null ? {} : readFront(text);
    const concept = conceptName(frontText(front, "概念")) || stripExt(basename(path));
    if (!blueprints.has(concept.toLowerCase())) blueprints.set(concept.toLowerCase(), path);
  });

  const concepts: Concept[] = conceptPaths.map((path, i) => {
    const concept = readConcept(path, conceptTexts[i]);
    return {
      ...concept,
      group: index.byPath.get(pathKey(path))?.group ?? "",
      order: index.byPath.get(pathKey(path))?.order ?? Number.MAX_SAFE_INTEGER,
      blueprint: blueprints.get(concept.name.toLowerCase()) ?? null,
    };
  });

  const journal: JournalEntry[] = journalPaths
    .map((path, i) => {
      const text = journalTexts[i];
      const front = text === null ? {} : readFront(text);
      return {
        path,
        date: frontText(front, "日期") || stripExt(basename(path)).slice(0, 10),
        mode: frontText(front, "模式"),
        summary: text === null ? "" : firstParagraph(splitDocument(text).body),
      };
    })
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      // The same day: 2026-12-15-2 came after 2026-12-15.
      const stem = (p: string) => stripExt(basename(p));
      return stem(b.path).localeCompare(stem(a.path), undefined, { numeric: true });
    });

  return {
    concepts,
    groups: index.groups,
    questions: openQuestions(body),
    journal,
  };
}

/** Days from `today` to `date` (both YYYY-MM-DD); null when `date` is not a date. */
export function daysUntil(date: string, today: string): number | null {
  const parse = (d: string) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d.trim());
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
  };
  const a = parse(today);
  const b = parse(date);
  return a === null || b === null ? null : Math.round((b - a) / 86_400_000);
}
