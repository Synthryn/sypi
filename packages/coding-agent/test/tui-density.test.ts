import { describe, expect, it } from "vitest";
import {
  DEFAULT_DENSITY,
  densityLevel,
  densityMetrics,
  effectiveDensity,
  entryRows,
  FRAME_MIN_COLUMNS,
  parseDensity,
} from "../src/core/tui/density.ts";

describe("transcript density level", () => {
  it("defaults to carded density", () => {
    expect(DEFAULT_DENSITY).toBe("carded");
    expect(densityLevel(undefined, {})).toBe("carded");
  });

  it("lets the environment override the profile value", () => {
    expect(densityLevel("dense", {})).toBe("dense");
    expect(densityLevel("dense", { SYPI_DENSITY: "compact" })).toBe("compact");
  });

  it("ignores unknown values", () => {
    expect(parseDensity("cosy")).toBeUndefined();
    expect(densityLevel("cosy", { SYPI_DENSITY: "also-not" })).toBe("carded");
  });
});

describe("transcript density narrow collapse", () => {
  it("keeps frames while there is room for them", () => {
    expect(effectiveDensity("carded", FRAME_MIN_COLUMNS)).toBe("carded");
    expect(effectiveDensity("carded", 120)).toBe("carded");
  });

  it("collapses carded to compact rather than drawing an unusable frame", () => {
    expect(effectiveDensity("carded", 20)).toBe("compact");
    expect(effectiveDensity("carded", FRAME_MIN_COLUMNS - 1)).toBe("compact");
  });

  it("leaves explicitly cheaper densities unchanged", () => {
    for (const width of [1, 20, 80]) {
      expect(effectiveDensity("dense", width)).toBe("dense");
      expect(effectiveDensity("compact", width)).toBe("compact");
    }
  });
});

describe("transcript density row cost", () => {
  it("accounts for card chrome and gaps", () => {
    const carded = entryRows("carded", 1, 20);
    const dense = entryRows("dense", 1, 20);
    expect(carded / dense).toBeGreaterThan(2);
    expect(carded / dense).toBeLessThan(3.5);
    expect(carded - dense).toBe(20 * densityMetrics("carded").chromeRows + 19);
  });

  it("charges no gap for one entry and none for dense entries", () => {
    expect(entryRows("carded", 1, 1)).toBe(densityMetrics("carded").chromeRows + 2);
    expect(entryRows("dense", 2, 3)).toBe(9);
    expect(entryRows("carded", 1, 0)).toBe(0);
  });
});
