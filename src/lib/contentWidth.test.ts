import { describe, expect, it } from "vitest";
import { nextWidthSetting, widthSetting } from "./contentWidth";

describe("content width", () => {
  it("treats unknown or missing stored values as normal", () => {
    expect(widthSetting("wide")).toBe("wide");
    expect(widthSetting("full")).toBe("full");
    expect(widthSetting("")).toBe("normal");
    expect(widthSetting(undefined)).toBe("normal");
    expect(widthSetting("huge")).toBe("normal");
  });

  it("cycles normal → wide → full → normal", () => {
    expect(nextWidthSetting("normal")).toBe("wide");
    expect(nextWidthSetting("wide")).toBe("full");
    expect(nextWidthSetting("full")).toBe("normal");
  });
});
