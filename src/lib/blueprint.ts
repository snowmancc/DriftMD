/**
 * Concept blueprints: a Markdown document that breaks a concept down into
 * steps, read as an article anywhere and shown step by step with a diagram in
 * DriftMD. The diagram is described in a `blueprint` code block under the
 * heading 「圖」 (the format the agent's instructions describe).
 */
import { splitDocument } from "./document";
import { frontText, readFront } from "./frontMatter";

export const ICONS = [
  "人",
  "電腦",
  "手機",
  "伺服器",
  "資料庫",
  "雲",
  "文件",
  "鎖",
  "齒輪",
  "訊息",
  "儲存",
  "網路",
  "群組",
  "時鐘",
  "程式",
  "文字",
] as const;
export type Icon = (typeof ICONS)[number];

export interface Part {
  name: string;
  icon: Icon;
  /** Grid place, from 1; null when the definition leaves it to DriftMD. */
  col: number | null;
  row: number | null;
}

export interface Link {
  a: string;
  b: string;
}

export interface Flow {
  from: string;
  to: string;
  kind: string;
}

export interface Value {
  item: string;
  /** The value as written, e.g. "20 ms". */
  text: string;
  /** Its number, when it has one. */
  number: number | null;
  unit: string;
}

export interface DiagramStep {
  /** Parts (by name) and links (`a -- b`) that light up at this step. */
  light: string[];
  flows: Flow[];
  values: Value[];
}

export interface Diagram {
  parts: Part[];
  links: Link[];
  /** The total card's name; null when there is none. */
  total: string | null;
  /** By step number (1-based). */
  steps: Map<number, DiagramStep>;
}

export interface Step {
  number: number;
  title: string;
  /** The step's text (Markdown), without its key concept. */
  text: string;
  /** The key concept (Markdown), if any. */
  keyConcept: string;
}

export interface Goal {
  text: string;
  done: boolean;
}

export interface Blueprint {
  title: string;
  intro: string;
  time: string;
  concept: string;
  author: string;
  goals: Goal[];
  steps: Step[];
  diagram: Diagram | null;
  /** What is wrong with the diagram, by line of its block. */
  problems: string[];
}

export function isBlueprint(content: string): boolean {
  return frontText(readFront(content), "類型") === "藍圖";
}

export const linkKey = (a: string, b: string) => [a, b].sort().join(" -- ");

function splitList(text: string): string[] {
  return text
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Reads the diagram block. Problems are collected; what can be read is kept. */
export function parseDiagram(block: string): { diagram: Diagram; problems: string[] } {
  const diagram: Diagram = { parts: [], links: [], total: null, steps: new Map() };
  const problems: string[] = [];
  let section: "parts" | "links" | "step" | null = null;
  let step: DiagramStep | null = null;
  const lines = block.replace(/\r\n/g, "\n").split("\n");
  lines.forEach((raw, i) => {
    const where = `第 ${i + 1} 行`;
    const line = raw.replace(/\s+#.*$/, "").trimEnd();
    if (!line.trim()) return;
    const top = !/^\s/.test(line);
    const text = line.trim();
    if (top) {
      section = null;
      step = null;
      if (/^元件\s*[:：]\s*$/.test(text)) section = "parts";
      else if (/^連線\s*[:：]\s*$/.test(text)) section = "links";
      else if (/^總計\s*[:：]/.test(text)) diagram.total = text.replace(/^總計\s*[:：]/, "").trim() || "總計";
      else {
        const m = /^步驟\s*(\d+)\s*[:：]\s*$/.exec(text);
        if (m) {
          section = "step";
          step = diagram.steps.get(Number(m[1])) ?? { light: [], flows: [], values: [] };
          diagram.steps.set(Number(m[1]), step);
        } else problems.push(`${where}：看不懂「${text}」`);
      }
      return;
    }
    const item = text.replace(/^-\s*/, "");
    if (section === "parts") {
      const m = /^(.+?)\s*[:：]\s*([^@]+?)\s*(?:@\s*(\d+)\s*[,，]\s*(\d+))?$/.exec(item);
      if (!m) {
        problems.push(`${where}：元件要寫成「名稱: 圖示 @ 欄,列」`);
        return;
      }
      const icon = (ICONS as readonly string[]).includes(m[2].trim()) ? (m[2].trim() as Icon) : "文字";
      if (icon === "文字" && m[2].trim() !== "文字") problems.push(`${where}：沒有「${m[2].trim()}」這個圖示，改用文字卡片`);
      if (diagram.parts.some((p) => p.name === m[1].trim())) problems.push(`${where}：元件「${m[1].trim()}」重複了`);
      else diagram.parts.push({ name: m[1].trim(), icon, col: m[3] ? Number(m[3]) : null, row: m[4] ? Number(m[4]) : null });
    } else if (section === "links") {
      const m = /^(.+?)\s*--\s*(.+)$/.exec(item);
      if (!m) problems.push(`${where}：連線要寫成「元件 -- 元件」`);
      else diagram.links.push({ a: m[1].trim(), b: m[2].trim() });
    } else if (section === "step" && step) {
      const m = /^(亮起|流動|數值)\s*[:：]\s*(.*)$/.exec(item);
      if (!m) {
        problems.push(`${where}：步驟底下只能寫「亮起」「流動」「數值」`);
        return;
      }
      if (m[1] === "亮起") {
        step.light.push(...splitList(m[2]).map((x) => (x.includes("--") ? linkKey(...(x.split("--").map((s) => s.trim()) as [string, string])) : x)));
      } else if (m[1] === "流動") {
        const f = /^(.+?)\s*->\s*(.+?)\s*(?:[(（]\s*(.+?)\s*[)）])?$/.exec(m[2].trim());
        if (!f) problems.push(`${where}：流動要寫成「來源 -> 目的 (類別)」`);
        else step.flows.push({ from: f[1].trim(), to: f[2].trim(), kind: f[3]?.trim() || "流動" });
      } else {
        const v = /^(.+?)\s*=\s*(.+)$/.exec(m[2].trim());
        if (!v) problems.push(`${where}：數值要寫成「項目 = 值 單位」`);
        else {
          const num = /^(-?\d+(?:\.\d+)?)\s*(.*)$/.exec(v[2].trim());
          step.values.push({
            item: v[1].trim(),
            text: v[2].trim(),
            number: num ? Number(num[1]) : null,
            unit: num ? num[2].trim() : "",
          });
        }
      }
    } else problems.push(`${where}：「${text}」不屬於任何一段`);
  });

  // Everything a step or link names must be a part.
  const names = new Set(diagram.parts.map((p) => p.name));
  const keys = new Set(diagram.links.map((l) => linkKey(l.a, l.b)));
  for (const link of diagram.links) {
    for (const end of [link.a, link.b]) if (!names.has(end)) problems.push(`連線「${link.a} -- ${link.b}」的「${end}」不是元件`);
  }
  for (const [n, s] of diagram.steps) {
    for (const x of s.light) if (!names.has(x) && !keys.has(x)) problems.push(`步驟 ${n}：亮起的「${x}」不是元件或連線`);
    for (const f of s.flows) {
      for (const end of [f.from, f.to]) if (!names.has(end)) problems.push(`步驟 ${n}：流動的「${end}」不是元件`);
      if (names.has(f.from) && names.has(f.to) && !keys.has(linkKey(f.from, f.to))) {
        problems.push(`步驟 ${n}：「${f.from}」和「${f.to}」之間沒有連線，流動畫成直線`);
      }
    }
  }
  return { diagram, problems };
}

const STEP_HEADING = /^##\s+(\d+)[.．、]\s*(.+?)\s*$/;

/** Reads a whole blueprint document. */
export function parseBlueprint(content: string): Blueprint {
  const front = readFront(content);
  const body = splitDocument(content).body.replace(/\r\n/g, "\n");
  const lines = body.split("\n");
  let title = "";
  const intro: string[] = [];
  const goals: Goal[] = [];
  const steps: Step[] = [];
  let diagramBlock: string | null = null;
  let where: "intro" | "goals" | "step" | "diagram" | "other" = "intro";
  let current: { number: number; title: string; lines: string[] } | null = null;
  let fence: string | null = null;
  let fenceInfo = "";
  let fenceLines: string[] = [];

  const finishStep = () => {
    if (!current) return;
    const text = current.lines.join("\n");
    const key: string[] = [];
    const rest: string[] = [];
    let inKey = false;
    for (const line of text.split("\n")) {
      const quote = /^>\s?(.*)$/.exec(line);
      if (quote && (inKey || /^關鍵概念\s*[:：]/.test(quote[1].trim()))) {
        inKey = true;
        key.push(quote[1].replace(/^關鍵概念\s*[:：]\s*/, ""));
      } else {
        inKey = false;
        rest.push(line);
      }
    }
    steps.push({ number: current.number, title: current.title, text: rest.join("\n").trim(), keyConcept: key.join("\n").trim() });
    current = null;
  };

  for (const line of lines) {
    if (fence) {
      if (line.trim().startsWith(fence) && line.trim().replace(/[`~]/g, "") === "") {
        if (where === "diagram" && fenceInfo === "blueprint" && diagramBlock === null) diagramBlock = fenceLines.join("\n");
        if (where === "step" && current) current.lines.push(line);
        fence = null;
        continue;
      }
      fenceLines.push(line);
      if (where === "step" && current) current.lines.push(line);
      continue;
    }
    const opening = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
    if (opening) {
      fence = opening[1];
      fenceInfo = opening[2].toLowerCase();
      fenceLines = [];
      if (where === "step" && current) current.lines.push(line);
      continue;
    }
    const h1 = /^#\s+(.+?)\s*$/.exec(line);
    if (h1 && !title) {
      title = h1[1];
      continue;
    }
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      finishStep();
      const stepHeading = STEP_HEADING.exec(line);
      if (stepHeading) {
        where = "step";
        current = { number: Number(stepHeading[1]), title: stepHeading[2], lines: [] };
      } else if (/^你將學到/.test(h2[1])) where = "goals";
      else if (/^圖$/.test(h2[1].trim())) where = "diagram";
      else where = "other";
      continue;
    }
    if (where === "intro") intro.push(line);
    else if (where === "goals") {
      const task = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line);
      if (task) goals.push({ text: task[2].trim(), done: task[1] !== " " });
    } else if (where === "step" && current) current.lines.push(line);
  }
  finishStep();

  let diagram: Diagram | null = null;
  let problems: string[] = [];
  if (diagramBlock !== null) {
    ({ diagram, problems } = parseDiagram(diagramBlock));
  } else {
    problems = ["還沒有圖：在「## 圖」一節加上 blueprint 程式碼區塊後才會顯示。"];
  }
  steps.sort((a, b) => a.number - b.number);
  return {
    title: title || frontText(front, "概念") || "藍圖",
    intro: intro.join("\n").trim(),
    time: frontText(front, "預估時間"),
    concept: frontText(front, "概念"),
    author: frontText(front, "撰寫"),
    goals,
    steps,
    diagram,
    problems,
  };
}

/** What has lit up by step `n` (1-based): parts and links, and those new at `n`. */
export function litAt(diagram: Diagram, n: number): { lit: Set<string>; fresh: Set<string> } {
  const lit = new Set<string>();
  const fresh = new Set<string>();
  for (let i = 1; i <= n; i++) {
    for (const x of diagram.steps.get(i)?.light ?? []) {
      if (i === n && !lit.has(x)) fresh.add(x);
      lit.add(x);
    }
  }
  // A part that takes part in a flow is shown, even if not named to light up.
  for (const f of diagram.steps.get(n)?.flows ?? []) {
    for (const x of [f.from, f.to, linkKey(f.from, f.to)]) {
      if (!lit.has(x)) {
        fresh.add(x);
        lit.add(x);
      }
    }
  }
  return { lit, fresh };
}

/** Every value card and what it shows at step `n`; plus the total if wanted. */
export function valuesAt(diagram: Diagram, n: number): { cards: { item: string; text: string | null }[]; total: string | null } {
  const order: string[] = [];
  const latest = new Map<string, Value>();
  const steps = [...diagram.steps.entries()].sort((a, b) => a[0] - b[0]);
  for (const [i, s] of steps) {
    for (const v of s.values) {
      if (!order.includes(v.item)) order.push(v.item);
      if (i <= n) latest.set(v.item, v);
    }
  }
  const cards = order.map((item) => ({ item, text: latest.get(item)?.text ?? null }));
  let total: string | null = null;
  if (diagram.total !== null) {
    const shown = [...latest.values()];
    const units = new Set(shown.map((v) => v.unit));
    if (shown.length === 0) total = null;
    else if (shown.every((v) => v.number !== null) && units.size === 1) {
      const sum = shown.reduce((s, v) => s + (v.number ?? 0), 0);
      total = `${Math.round(sum * 1000) / 1000}${[...units][0] ? ` ${[...units][0]}` : ""}`;
    } else total = "單位不一致，無法加總";
  }
  return { cards, total };
}

/** Flow kinds in the order they first appear, so each keeps its color. */
export function flowKinds(diagram: Diagram): string[] {
  const kinds: string[] = [];
  for (const [, s] of [...diagram.steps.entries()].sort((a, b) => a[0] - b[0])) {
    for (const f of s.flows) if (!kinds.includes(f.kind)) kinds.push(f.kind);
  }
  return kinds;
}

export interface Placed extends Part {
  x: number;
  y: number;
}

export const CARD_W = 132;
export const CARD_H = 64;
const GAP_X = 64;
const GAP_Y = 48;

/**
 * Where each part goes: at its grid place, or (without one) in the next free
 * place of the first row; two parts never share a place.
 */
export function layout(parts: Part[]): { placed: Placed[]; width: number; height: number } {
  const taken = new Set<string>();
  const placed: Placed[] = [];
  const at = (col: number, row: number) => `${col},${row}`;
  const withPlace = parts.filter((p) => p.col !== null && p.row !== null);
  const without = parts.filter((p) => p.col === null || p.row === null);
  const put = (part: Part, col: number, row: number) => {
    taken.add(at(col, row));
    placed.push({ ...part, col, row, x: 24 + (col - 1) * (CARD_W + GAP_X), y: 24 + (row - 1) * (CARD_H + GAP_Y) });
  };
  for (const part of withPlace) {
    let col = Math.max(1, part.col!);
    const row = Math.max(1, part.row!);
    while (taken.has(at(col, row))) col++;
    put(part, col, row);
  }
  let next = 1;
  for (const part of without) {
    while (taken.has(at(next, 1))) next++;
    put(part, next, 1);
  }
  const width = Math.max(...placed.map((p) => p.x + CARD_W), 200) + 24;
  const height = Math.max(...placed.map((p) => p.y + CARD_H), 100) + 24;
  return { placed, width, height };
}

/** The ends of a line between two cards, at their edges rather than centers. */
export function edgeLine(a: Placed, b: Placed): { x1: number; y1: number; x2: number; y2: number } {
  const ca = { x: a.x + CARD_W / 2, y: a.y + CARD_H / 2 };
  const cb = { x: b.x + CARD_W / 2, y: b.y + CARD_H / 2 };
  const clip = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (dx === 0 && dy === 0) return from;
    const sx = dx === 0 ? Infinity : CARD_W / 2 / Math.abs(dx);
    const sy = dy === 0 ? Infinity : CARD_H / 2 / Math.abs(dy);
    const s = Math.min(sx, sy);
    return { x: from.x + dx * s, y: from.y + dy * s };
  };
  const p1 = clip(ca, cb);
  const p2 = clip(cb, ca);
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

/** An empty blueprint for the user to write (mastery mode). */
export function skeleton(concept: string, conceptLink: string, today: string): string {
  return [
    "---",
    "類型: 藍圖",
    `概念: ${concept}`,
    "預估時間: 5 分鐘",
    "撰寫: 自己",
    `建立日期: ${today}`,
    "---",
    "",
    `# ${concept}`,
    "",
    `用一兩句話說明這份藍圖要拆解什麼（對應概念：[${concept}](<${conceptLink}>)）。`,
    "",
    "## 你將學到",
    "",
    "- [ ] 走完之後你應該懂的第一件事",
    "- [ ] 第二件事",
    "",
    "## 1. 第一步的標題",
    "",
    "這一步發生什麼事。",
    "",
    "> 關鍵概念：這一步最重要的觀念。",
    "",
    "## 2. 第二步的標題",
    "",
    "這一步發生什麼事。",
    "",
    "## 3. 第三步的標題",
    "",
    "這一步發生什麼事。",
    "",
    "## 圖",
    "",
    "寫好上面的步驟後，在藍圖畫面按「幫我畫圖」，agent 會依你的步驟在這裡加上圖的定義。",
    "",
  ].join("\n");
}
