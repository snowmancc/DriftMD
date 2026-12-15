/**
 * The part of a document a block belongs to, for handing it to the agent:
 * the heading above the block and everything under that heading, down to the
 * next heading of the same or a higher level.
 */

/** Which top-level blocks make up a section: `start` up to, not including, `end`. */
export interface SectionRange {
  start: number;
  end: number;
  /** Index of the section's heading, or null for the part before the first heading. */
  heading: number | null;
}

/**
 * The section that the top-level block at `index` belongs to. `levels` holds
 * each top-level block's heading level (1–6), or null for any other block.
 */
export function sectionRange(levels: readonly (number | null)[], index: number): SectionRange {
  const at = Math.max(0, Math.min(index, levels.length - 1));
  let heading: number | null = null;
  for (let i = at; i >= 0; i--) {
    if (levels[i] != null) {
      heading = i;
      break;
    }
  }
  if (heading === null) {
    // Before the first heading: everything up to it.
    const first = levels.findIndex((level) => level != null);
    return { start: 0, end: first === -1 ? levels.length : first, heading: null };
  }
  const level = levels[heading]!;
  let end = levels.length;
  for (let i = heading + 1; i < levels.length; i++) {
    const other = levels[i];
    if (other != null && other <= level) {
      end = i;
      break;
    }
  }
  return { start: heading, end, heading };
}

/** A short name for a section in menus and notices. */
export function sectionName(text: string, max = 20): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "這一段";
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : flat;
}

/**
 * What is pasted into the agent's input: where the text comes from, then the
 * text, ending on a new line so the question can follow it.
 */
export function agentPasteText(path: string, markdown: string): string {
  return `以下內容摘自 ${path}：\n\n${markdown.trim()}\n\n`;
}
