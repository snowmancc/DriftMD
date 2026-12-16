import { describe, expect, it } from "vitest";
import type { TreeNode } from "./api";
import {
  basename,
  countFiles,
  dirname,
  findFile,
  isInside,
  joinPath,
  movedPath,
  resolveLocalImage,
  samePath,
} from "./paths";

const file = (path: string): TreeNode => ({
  name: basename(path),
  path,
  kind: "file",
  children: [],
  missing: false,
});
const dir = (path: string, children: TreeNode[]): TreeNode => ({
  name: basename(path),
  path,
  kind: "dir",
  children,
  missing: false,
});

describe("path comparison", () => {
  it("ignores case, separator style, trailing separators and the \\\\?\\ prefix", () => {
    expect(samePath("C:\\Notes\\A.md", "c:/notes/a.md")).toBe(true);
    expect(samePath("\\\\?\\C:\\Notes\\a.md", "C:\\Notes\\a.md")).toBe(true);
    expect(samePath("C:\\Notes\\", "C:\\Notes")).toBe(true);
    expect(samePath("C:\\Notes\\a.md", "C:\\Notes\\b.md")).toBe(false);
  });

  it("isInside matches whole path segments only", () => {
    expect(isInside("C:\\notes\\sub\\a.md", "C:\\Notes")).toBe(true);
    expect(isInside("C:\\notes", "C:\\notes")).toBe(true);
    expect(isInside("C:\\notes-old\\a.md", "C:\\notes")).toBe(false);
  });

  it("basename and dirname", () => {
    expect(basename("C:\\notes\\a.md")).toBe("a.md");
    expect(basename("/home/me/notes/")).toBe("notes");
    expect(dirname("C:\\notes\\sub\\a.md")).toBe("C:\\notes\\sub");
    expect(dirname("/home/me/a.md")).toBe("/home/me");
  });
});

describe("tree helpers", () => {
  const tree = [
    dir("C:\\notes", [
      dir("C:\\notes\\sub", [file("C:\\notes\\sub\\deep.md")]),
      file("C:\\notes\\top.md"),
    ]),
    dir("D:\\other", [file("D:\\other\\x.md")]),
  ];

  it("finds a file and its ancestor folders", () => {
    const found = findFile(tree, "c:/notes/sub/DEEP.md");
    expect(found?.node.path).toBe("C:\\notes\\sub\\deep.md");
    expect(found?.ancestors.map((a) => a.path)).toEqual(["C:\\notes", "C:\\notes\\sub"]);
    expect(findFile(tree, "D:\\other\\x.md")?.ancestors).toHaveLength(1);
  });

  it("returns null for folders and unknown files", () => {
    expect(findFile(tree, "C:\\notes\\sub")).toBeNull();
    expect(findFile(tree, "C:\\notes\\missing.md")).toBeNull();
    expect(findFile(tree, "E:\\a.md")).toBeNull();
  });

  it("counts files", () => {
    expect(countFiles(tree)).toBe(3);
    expect(countFiles([])).toBe(0);
  });
});

describe("resolveLocalImage", () => {
  const doc = "C:\\notes\\sub\\a.md";

  it("resolves relative links against the document folder", () => {
    expect(resolveLocalImage("img/pic.png", doc)).toBe("C:\\notes\\sub\\img\\pic.png");
    expect(resolveLocalImage("./pic.png", doc)).toBe("C:\\notes\\sub\\pic.png");
    expect(resolveLocalImage("../assets/pic.png", doc)).toBe("C:\\notes\\assets\\pic.png");
  });

  it("decodes percent-encoding and drops query and fragment", () => {
    expect(resolveLocalImage("my%20pic.png?raw=1#x", doc)).toBe("C:\\notes\\sub\\my pic.png");
  });

  it("keeps absolute paths", () => {
    expect(resolveLocalImage("D:/pics/a.png", doc)).toBe("D:\\pics\\a.png");
    expect(resolveLocalImage("/var/pics/a.png", "/home/me/a.md")).toBe("/var/pics/a.png");
    expect(resolveLocalImage("pic.png", "/home/me/a.md")).toBe("/home/me/pic.png");
  });

  it("leaves non-file links alone", () => {
    expect(resolveLocalImage("https://example.com/a.png", doc)).toBeNull();
    expect(resolveLocalImage("data:image/png;base64,AAAA", doc)).toBeNull();
    expect(resolveLocalImage("", doc)).toBeNull();
  });

  it("cannot climb above the drive root", () => {
    expect(resolveLocalImage("../../../../x.png", doc)).toBe("C:\\x.png");
  });
});

describe("movedPath", () => {
  it("puts the new name in place of the old one, inside the folder only", () => {
    expect(movedPath("C:\\n\\old\\a.md", "C:\\n\\old", "C:\\n\\new")).toBe("C:\\n\\new\\a.md");
    expect(movedPath("C:\\n\\Old\\s\\a.md", "C:\\n\\old\\", "C:\\n\\new")).toBe("C:\\n\\new\\s\\a.md");
    expect(movedPath("C:\\n\\old", "C:\\n\\old", "C:\\n\\new")).toBe("C:\\n\\new");
    expect(movedPath("C:\\n\\older\\a.md", "C:\\n\\old", "C:\\n\\new")).toBeNull();
  });
});

describe("joinPath", () => {
  it("uses the folder's separator", () => {
    expect(joinPath("C:\\notes\\", "概念", "a.md")).toBe("C:\\notes\\概念\\a.md");
    expect(joinPath("/home/me", "a.md")).toBe("/home/me/a.md");
  });
});
