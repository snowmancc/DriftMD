import { describe, expect, it } from "vitest";
import { nextThemeSetting, resolveTheme, themeSetting } from "./theme";

describe("theme", () => {
  it("treats unknown or missing stored values as following the system", () => {
    expect(themeSetting("dark")).toBe("dark");
    expect(themeSetting("light")).toBe("light");
    expect(themeSetting("system")).toBe("system");
    expect(themeSetting("")).toBe("system");
    expect(themeSetting(undefined)).toBe("system");
    expect(themeSetting("neon")).toBe("system");
  });

  it("follows the system only when asked to", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("cycles through all three settings", () => {
    expect(nextThemeSetting("system")).toBe("light");
    expect(nextThemeSetting("light")).toBe("dark");
    expect(nextThemeSetting("dark")).toBe("system");
  });
});
