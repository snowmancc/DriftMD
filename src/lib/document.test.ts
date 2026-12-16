import { describe, expect, it } from "vitest";
import { frontInner, joinDocument, splitDocument, withFrontInner } from "./document";

describe("splitDocument / joinDocument", () => {
  it("passes a plain document through", () => {
    const parts = splitDocument("# Title\n\ntext\n");
    expect(parts).toEqual({ bom: false, frontMatter: "", body: "# Title\n\ntext\n", eol: "\n" });
    expect(joinDocument(parts, parts.body)).toBe("# Title\n\ntext\n");
  });

  it("keeps front matter out of the body and restores it byte for byte", () => {
    const src = "---\ntitle: A\ntags: [x, y]\n---\n\n# Title\n";
    const parts = splitDocument(src);
    expect(parts.frontMatter).toBe("---\ntitle: A\ntags: [x, y]\n---\n\n");
    expect(parts.body).toBe("# Title\n");
    expect(joinDocument(parts, parts.body)).toBe(src);
    expect(joinDocument(parts, "# Changed\n")).toBe(
      "---\ntitle: A\ntags: [x, y]\n---\n\n# Changed\n",
    );
  });

  it("handles empty front matter and front matter that ends the file", () => {
    expect(splitDocument("---\n---\nbody").frontMatter).toBe("---\n---\n");
    const atEnd = splitDocument("---\na: 1\n---");
    expect(atEnd.frontMatter).toBe("---\na: 1\n---");
    expect(joinDocument(atEnd, "text\n")).toBe("---\na: 1\n---\ntext\n");
  });

  it("does not treat a horizontal rule or unclosed fence as front matter", () => {
    expect(splitDocument("---\n\ntext\n").frontMatter).toBe("");
    expect(splitDocument("text\n---\na: 1\n---\n").frontMatter).toBe("");
    expect(splitDocument("----\na: 1\n----\n").frontMatter).toBe("");
  });

  it("writes CRLF back to a CRLF file", () => {
    const parts = splitDocument("---\r\na: 1\r\n---\r\nline one\r\nline two\r\n");
    expect(parts.eol).toBe("\r\n");
    expect(parts.frontMatter).toBe("---\r\na: 1\r\n---\r\n");
    expect(joinDocument(parts, "line one\nline 2\n")).toBe(
      "---\r\na: 1\r\n---\r\nline one\r\nline 2\r\n",
    );
  });

  it("does not double CRLF when the body already has it", () => {
    const parts = splitDocument("a\r\nb\r\n");
    expect(joinDocument(parts, "a\r\nb\nc\n")).toBe("a\r\nb\r\nc\r\n");
  });

  it("keeps a UTF-8 BOM", () => {
    const parts = splitDocument("﻿---\na: 1\n---\ntext\n");
    expect(parts.bom).toBe(true);
    expect(parts.frontMatter).toBe("---\na: 1\n---\n");
    expect(joinDocument(parts, "new\n")).toBe("﻿---\na: 1\n---\nnew\n");
  });
});

describe("editing front matter", () => {
  it("changes only what is between the fences", () => {
    const fm = "---\r\na: 1\r\nb: 2\r\n---\r\n\r\n";
    expect(frontInner(fm)).toBe("a: 1\nb: 2");
    expect(withFrontInner(fm, "a: 3\nb: 2\n", "\r\n")).toBe("---\r\na: 3\r\nb: 2\r\n---\r\n\r\n");
    expect(withFrontInner("---\na: 1\n---", "", "\n")).toBe("---\n---");
  });
});
