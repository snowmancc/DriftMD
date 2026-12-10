/**
 * Parts of a file the editor does not handle itself and that must survive an
 * edit unchanged: YAML front matter, a UTF-8 BOM, and the line-ending style.
 */
export interface DocumentParts {
  bom: boolean;
  /** Front matter block with both `---` fences and the blank lines after it, or "". */
  frontMatter: string;
  body: string;
  eol: "\n" | "\r\n";
}

// The block, plus any blank lines after it so they are preserved too.
const FRONT_MATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/;

export function splitDocument(content: string): DocumentParts {
  const bom = content.startsWith("﻿");
  const text = bom ? content.slice(1) : content;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const match = FRONT_MATTER.exec(text);
  const frontMatter = match ? match[0] : "";
  return { bom, frontMatter, body: text.slice(frontMatter.length), eol };
}

/** Rebuild the file text from the untouched parts and the edited body. */
export function joinDocument(parts: Omit<DocumentParts, "body">, body: string): string {
  let normalized = body.replace(/\r\n/g, "\n");
  if (parts.eol === "\r\n") normalized = normalized.replace(/\n/g, "\r\n");
  let front = parts.frontMatter;
  if (front && !/\r?\n$/.test(front)) front += parts.eol;
  return (parts.bom ? "﻿" : "") + front + normalized;
}
