import { resolveLocalImage } from "./paths";

/** What a link in a document points at. */
export type LinkTarget =
  | { kind: "web"; url: string }
  /** A heading in the same document. */
  | { kind: "anchor"; anchor: string }
  /** A local file, with an optional heading in it. */
  | { kind: "file"; path: string; anchor: string | null }
  | { kind: "unsupported" };

const WINDOWS_ABSOLUTE = /^[a-zA-Z]:[\\/]/;
const HAS_SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]+:/;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Relative links are resolved against the folder of the document they are in. */
export function classifyLink(href: string, docPath: string): LinkTarget {
  const target = href.trim();
  if (!target) return { kind: "unsupported" };
  if (/^https?:\/\//i.test(target)) return { kind: "web", url: target };
  if (target.startsWith("#")) {
    const anchor = decode(target.slice(1));
    return anchor ? { kind: "anchor", anchor } : { kind: "unsupported" };
  }
  if (!WINDOWS_ABSOLUTE.test(target) && HAS_SCHEME.test(target)) return { kind: "unsupported" };
  const hash = target.indexOf("#");
  const file = hash < 0 ? target : target.slice(0, hash);
  const anchor = hash < 0 ? "" : decode(target.slice(hash + 1));
  const path = resolveLocalImage(file, docPath);
  if (!path) return { kind: "unsupported" };
  return { kind: "file", path, anchor: anchor || null };
}

/** A path as a link address: forward slashes, characters that would break a Markdown link encoded. */
function linkAddress(parts: string[]): string {
  return parts
    .map((part) =>
      /^[a-zA-Z]:$/.test(part)
        ? part
        : encodeURIComponent(part).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")),
    )
    .join("/");
}

/**
 * The address to write in `fromDoc` to link to `toPath`: relative to the
 * document's folder when both are on the same drive, otherwise absolute.
 * Without a document to link from, the address is absolute.
 */
export function linkTo(toPath: string, fromDoc: string | null): string {
  const split = (p: string) => p.split(/[\\/]/).filter((part, i) => part !== "" || i === 0);
  const to = split(toPath);
  if (fromDoc === null) return linkAddress(to);
  const from = split(fromDoc).slice(0, -1);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (from.length === 0 || !same(from[0], to[0])) return linkAddress(to);
  let common = 0;
  while (common < from.length && common < to.length - 1 && same(from[common], to[common])) common += 1;
  const up = from.slice(common).map(() => "..");
  return linkAddress([...up, ...to.slice(common)]);
}

/** A Markdown link to a document, titled with its file name. */
export function markdownLinkTo(toPath: string, fromDoc: string | null): string {
  const name = (toPath.split(/[\\/]/).pop() ?? toPath).replace(/\.(md|markdown)$/i, "");
  const title = name.replace(/([\\[\]])/g, "\\$1");
  return `[${title}](${linkTo(toPath, fromDoc)})`;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

/**
 * The anchor a heading gets, the way GitHub and most Markdown tools make it:
 * lower-cased, punctuation dropped, spaces turned into dashes.
 */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * Index of the heading an anchor refers to, or -1. Repeated headings are
 * numbered (`title`, `title-1`, ...); the heading's exact text also matches.
 */
export function findHeading(headings: string[], anchor: string): number {
  const wanted = anchor.trim().toLowerCase();
  const seen = new Map<string, number>();
  const slugs = headings.map((text) => {
    const slug = headingSlug(text);
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    return n === 0 ? slug : `${slug}-${n}`;
  });
  const bySlug = slugs.indexOf(wanted);
  if (bySlug >= 0) return bySlug;
  const bySlugged = slugs.indexOf(headingSlug(anchor));
  if (bySlugged >= 0) return bySlugged;
  return headings.findIndex((text) => text.trim().toLowerCase() === wanted);
}
