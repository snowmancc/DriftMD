import { describe, expect, it } from "vitest";
import { dropIndex, moveItem } from "./tabs";

describe("moveItem", () => {
  const list = ["a", "b", "c", "d"];
  it("moves an item forward and backward", () => {
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
  });
  it("clamps the target and leaves the list alone when nothing moves", () => {
    expect(moveItem(list, 1, 99)).toEqual(["a", "c", "d", "b"]);
    expect(moveItem(list, 1, -5)).toEqual(["b", "a", "c", "d"]);
    expect(moveItem(list, 2, 2)).toBe(list);
    expect(moveItem(list, 9, 0)).toBe(list);
  });
});

describe("dropIndex", () => {
  // Three tabs: 0–100, 100–300 (wide), 300–400.
  const boxes = [
    { left: 0, right: 100 },
    { left: 100, right: 300 },
    { left: 300, right: 400 },
  ];
  it("stays put until the pointer passes a neighbour's middle", () => {
    expect(dropIndex(150, boxes, 0)).toBe(0);
    expect(dropIndex(201, boxes, 0)).toBe(1);
    expect(dropIndex(349, boxes, 0)).toBe(1);
    expect(dropIndex(351, boxes, 0)).toBe(2);
  });
  it("works leftwards too", () => {
    expect(dropIndex(250, boxes, 2)).toBe(2);
    expect(dropIndex(199, boxes, 2)).toBe(1);
    expect(dropIndex(49, boxes, 2)).toBe(0);
    expect(dropIndex(-500, boxes, 1)).toBe(0);
    expect(dropIndex(5000, boxes, 1)).toBe(2);
  });
});
