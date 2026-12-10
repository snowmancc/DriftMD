import { describe, expect, it } from "vitest";
import { clampSize, MARGIN, MIN_SIZE } from "./terminalSize";

const viewport = { width: 1200, height: 800 };

describe("clampSize", () => {
  it("keeps a size that fits", () => {
    expect(clampSize({ width: 600, height: 400 }, viewport)).toEqual({ width: 600, height: 400 });
  });

  it("does not go below the minimum", () => {
    expect(clampSize({ width: 10, height: 10 }, viewport)).toEqual(MIN_SIZE);
  });

  it("stays inside the main window", () => {
    expect(clampSize({ width: 5000, height: 5000 }, viewport)).toEqual({
      width: viewport.width - MARGIN * 2,
      height: viewport.height - MARGIN * 2,
    });
  });

  it("fits a main window smaller than the minimum", () => {
    expect(clampSize({ width: 600, height: 400 }, { width: 300, height: 200 })).toEqual({
      width: 300 - MARGIN * 2,
      height: 200 - MARGIN * 2,
    });
  });

  it("rounds to whole pixels", () => {
    expect(clampSize({ width: 600.4, height: 400.6 }, viewport)).toEqual({ width: 600, height: 401 });
  });
});
