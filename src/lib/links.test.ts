import { describe, expect, it } from "vitest";
import { classifyLink, findHeading, headingSlug, isMarkdownPath, linkTo, markdownLinkTo } from "./links";

const doc = "C:\\notes\\projects\\plan.md";

describe("classifyLink", () => {
  it("recognises web addresses", () => {
    expect(classifyLink("https://example.com/a#b", doc)).toEqual({ kind: "web", url: "https://example.com/a#b" });
    expect(classifyLink("HTTP://example.com", doc).kind).toBe("web");
  });

  it("resolves relative files against the document's folder", () => {
    expect(classifyLink("./spec.md", doc)).toEqual({ kind: "file", path: "C:\\notes\\projects\\spec.md", anchor: null });
    expect(classifyLink("../todo.md", doc)).toEqual({ kind: "file", path: "C:\\notes\\todo.md", anchor: null });
    expect(classifyLink("sub/a%20b.md", doc)).toEqual({ kind: "file", path: "C:\\notes\\projects\\sub\\a b.md", anchor: null });
  });

  it("keeps absolute paths", () => {
    expect(classifyLink("D:/work/x.md", doc)).toEqual({ kind: "file", path: "D:\\work\\x.md", anchor: null });
  });

  it("splits off the heading", () => {
    expect(classifyLink("spec.md#%E5%AE%89%E8%A3%9D", doc)).toEqual({
      kind: "file",
      path: "C:\\notes\\projects\\spec.md",
      anchor: "安裝",
    });
    expect(classifyLink("#安裝", doc)).toEqual({ kind: "anchor", anchor: "安裝" });
  });

  it("does not open other schemes or empty links", () => {
    for (const href of ["mailto:a@b.c", "javascript:alert(1)", "file:///C:/x.md", "", "#"]) {
      expect(classifyLink(href, doc).kind).toBe("unsupported");
    }
  });
});

describe("linkTo", () => {
  it("is relative to the document it will be written in", () => {
    expect(linkTo("C:\\notes\\projects\\spec.md", doc)).toBe("spec.md");
    expect(linkTo("C:\\notes\\todo.md", doc)).toBe("../todo.md");
    expect(linkTo("C:\\notes\\projects\\sub\\deep.md", doc)).toBe("sub/deep.md");
    expect(linkTo("C:\\other\\x.md", doc)).toBe("../../other/x.md");
    expect(linkTo("c:\\NOTES\\todo.md", doc)).toBe("../todo.md");
  });

  it("is absolute across drives or without a document", () => {
    expect(linkTo("D:\\work\\x.md", doc)).toBe("D:/work/x.md");
    expect(linkTo("C:\\notes\\todo.md", null)).toBe("C:/notes/todo.md");
  });

  it("encodes what would break a Markdown link, and resolves back to the same file", () => {
    const target = "C:\\notes\\my notes\\會議 (一).md";
    const address = linkTo(target, doc);
    expect(address).toBe("../my%20notes/%E6%9C%83%E8%AD%B0%20%28%E4%B8%80%29.md");
    expect(classifyLink(address, doc)).toEqual({ kind: "file", path: target, anchor: null });
    expect(classifyLink(linkTo(target, null), doc)).toEqual({ kind: "file", path: target, anchor: null });
  });

  it("makes a Markdown link titled with the file name", () => {
    expect(markdownLinkTo("C:\\notes\\todo.md", doc)).toBe("[todo](../todo.md)");
    expect(markdownLinkTo("C:\\notes\\a[1].markdown", null)).toBe("[a\\[1\\]](C:/notes/a%5B1%5D.markdown)");
  });
});

describe("headings", () => {
  it("makes anchors the usual way", () => {
    expect(headingSlug("Getting Started!")).toBe("getting-started");
    expect(headingSlug("安裝 與 設定")).toBe("安裝-與-設定");
    expect(headingSlug("API (v2)")).toBe("api-v2");
  });

  it("finds a heading by anchor, numbering repeats", () => {
    const headings = ["簡介", "安裝", "Usage", "安裝"];
    expect(findHeading(headings, "安裝")).toBe(1);
    expect(findHeading(headings, "安裝-1")).toBe(3);
    expect(findHeading(headings, "usage")).toBe(2);
    expect(findHeading(headings, "Usage")).toBe(2);
    expect(findHeading(headings, "沒有")).toBe(-1);
  });

  it("knows Markdown files by extension", () => {
    expect(isMarkdownPath("a.MD") && isMarkdownPath("b.markdown")).toBe(true);
    expect(isMarkdownPath("a.png")).toBe(false);
  });
});
