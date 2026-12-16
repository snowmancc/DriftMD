/**
 * Reading and changing the properties at the top of a note (YAML front
 * matter), for the simple shapes learning notes use: one-line values, lists
 * of values, and lists of one-line `type: value` pairs. A change rewrites
 * only the lines of the property it is about; the rest of the file, its
 * other properties and its line endings stay as they are.
 */
import { splitDocument } from "./document";

export type Pair = Record<string, string>;
export type FrontValue = string | string[] | Pair[];
export type Front = Record<string, FrontValue>;

function unquote(text: string): string {
  const value = text.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  // A comment after a plain value.
  return value.replace(/\s+#.*$/, "");
}

/** Items of an inline list such as `[a, "b, c"]`. */
function inlineList(text: string): string[] {
  const inner = text.trim().slice(1, -1);
  const items: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const ch of inner) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ",") {
      items.push(current);
      current = "";
    } else current += ch;
  }
  if (current.trim()) items.push(current);
  return items.map(unquote).filter((item) => item !== "");
}

const KEY_LINE = /^([^\s#:\-][^:]*?):(?:\s+(.*))?\s*$/;

/** The front matter block's text between its fences, or null when there is none. */
function block(content: string): string | null {
  const { frontMatter } = splitDocument(content);
  if (!frontMatter) return null;
  const lines = frontMatter.split(/\r?\n/);
  const close = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line));
  return lines.slice(1, close).join("\n");
}

export function parseFront(yaml: string): Front {
  const out: Front = {};
  const lines = yaml.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = KEY_LINE.exec(lines[i]);
    if (!match) continue;
    const key = match[1].trim();
    const rest = (match[2] ?? "").trim();
    if (rest) {
      out[key] = rest.startsWith("[") && rest.endsWith("]") ? inlineList(rest) : unquote(rest);
      continue;
    }
    // A list on the following, indented lines.
    const scalars: string[] = [];
    const pairs: Pair[] = [];
    while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === "")) {
      const line = lines[++i];
      const item = /^\s*-\s+(.*)$/.exec(line);
      const pair = (text: string) => /^([^:]+?):\s+(.*)$/.exec(text) ?? /^([^:]+?):$/.exec(text);
      if (item) {
        const found = pair(item[1]);
        if (found) pairs.push({ [found[1].trim()]: unquote(found[2] ?? "") });
        else if (item[1].trim()) scalars.push(unquote(item[1]));
      } else if (pairs.length > 0) {
        // More keys of the last pair's item.
        const found = pair(line.trim());
        if (found) pairs[pairs.length - 1][found[1].trim()] = unquote(found[2] ?? "");
      }
    }
    out[key] = pairs.length > 0 ? pairs : scalars.length > 0 ? scalars : "";
  }
  return out;
}

/** The properties of a note; empty when it has none or they cannot be read. */
export function readFront(content: string): Front {
  const yaml = block(content);
  return yaml === null ? {} : parseFront(yaml);
}

/** A property as one value; lists give their first item. */
export function frontText(front: Front, key: string): string {
  const value = front[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return "";
}

/** A property as a list of values. */
export function frontList(front: Front, key: string): string[] {
  const value = front[key];
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return [];
}

/** A property as a list of `type: value` pairs. */
export function frontPairs(front: Front, key: string): Pair[] {
  const value = front[key];
  return Array.isArray(value) ? value.filter((v): v is Pair => typeof v === "object") : [];
}

/** A value written on one line, quoted when YAML could read it as something else. */
export function yamlScalar(value: string): string {
  const flat = value.replace(/[\r\n]+/g, " ").trim();
  const risky =
    /^[[\]{}&*!|>%@`"'#?-]/.test(flat) || flat.includes(": ") || flat.includes(" #") || flat.endsWith(":");
  return risky ? `"${flat.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : flat;
}

/**
 * Set a property (null removes it). A string is one line; a list is written
 * as indented `- ` items. Only that property's lines change; a note without
 * properties gets a block at the top.
 */
export function setFront(content: string, key: string, value: string | string[] | Pair[] | null): string {
  const parts = splitDocument(content);
  const eol = parts.eol;
  const written: string[] =
    value === null
      ? []
      : typeof value === "string"
        ? [`${key}: ${yamlScalar(value)}`]
        : value.length === 0
          ? []
          : [
              `${key}:`,
              ...value.map((item) =>
                typeof item === "string"
                  ? `  - ${yamlScalar(item)}`
                  : Object.entries(item)
                      .map(([k, v], i) => `${i === 0 ? "  - " : "    "}${k}: ${yamlScalar(v)}`)
                      .join(eol),
              ),
            ];
  const bom = parts.bom ? "\uFEFF" : "";
  if (!parts.frontMatter) {
    if (written.length === 0) return content;
    return `${bom}---${eol}${written.join(eol)}${eol}---${eol}${eol}${parts.body}`;
  }
  // Work on the block line by line, keeping everything after it as it was.
  const lines = parts.frontMatter.split(/\r?\n/);
  const close = lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line));
  const inside = lines.slice(1, close);
  const after = lines.slice(close).join(eol);
  const start = inside.findIndex((line) => {
    const match = KEY_LINE.exec(line);
    return match !== null && match[1].trim() === key;
  });
  let next: string[];
  if (start < 0) {
    next = [...inside, ...written];
  } else {
    let end = start + 1;
    while (end < inside.length && (/^\s+\S/.test(inside[end]) || (inside[end].trim() === "" && /^\s+\S/.test(inside[end + 1] ?? "")))) end++;
    next = [...inside.slice(0, start), ...written, ...inside.slice(end)];
  }
  return `${bom}${[lines[0], ...next].join(eol)}${eol}${after}${parts.body}`;
}
