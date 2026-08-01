import { describe, expect, it } from "vitest";
import {
  DEFAULT_DENSITY,
  densityLevel,
  densityMetrics,
  effectiveDensity,
  entryRows,
  FRAME_MIN_COLUMNS,
  parseDensity,
} from "../../../../core/tui/density.ts";

describe("core/tui/density level", () => {
  it("ships carded, the decision the shell was built around", () => {
    expect(DEFAULT_DENSITY).toBe("carded");
    expect(densityLevel(undefined, {})).toBe("carded");
  });

  it("takes the profile's value, and lets the environment win over it", () => {
    expect(densityLevel("dense", {})).toBe("dense");
    expect(densityLevel("dense", { SYPI_DENSITY: "compact" })).toBe("compact");
  });

  it("ignores a value that names no level rather than throwing", () => {
    expect(parseDensity("cosy")).toBeUndefined();
    expect(densityLevel("cosy", { SYPI_DENSITY: "also-not" })).toBe("carded");
  });
});

describe("core/tui/density narrow collapse", () => {
  it("keeps frames while there is room for them", () => {
    expect(effectiveDensity("carded", FRAME_MIN_COLUMNS)).toBe("carded");
    expect(effectiveDensity("carded", 120)).toBe("carded");
  });

  it("collapses carded to compact rather than drawing a frame that will not fit", () => {
    expect(effectiveDensity("carded", 20)).toBe("compact");
    expect(effectiveDensity("carded", FRAME_MIN_COLUMNS - 1)).toBe("compact");
  });

  it("leaves an explicitly cheaper density alone at every width", () => {
    for (const width of [1, 20, 80]) {
      expect(effectiveDensity("dense", width)).toBe("dense");
      expect(effectiveDensity("compact", width)).toBe("compact");
    }
  });
});

describe("core/tui/density row cost", () => {
  it("prices carded near three times dense, the trade accepted with the default", () => {
    const carded = entryRows("carded", 1, 20);
    const dense = entryRows("dense", 1, 20);
    expect(carded / dense).toBeGreaterThan(2);
    expect(carded / dense).toBeLessThan(3.5);
    // The whole difference is chrome and gaps, so it is arithmetic, not a guess.
    expect(carded - dense).toBe(20 * densityMetrics("carded").chromeRows + 19);
  });

  it("charges no gap for a single entry and none at all when dense", () => {
    expect(entryRows("carded", 1, 1)).toBe(densityMetrics("carded").chromeRows + 2);
    expect(entryRows("dense", 2, 3)).toBe(9);
    expect(entryRows("carded", 1, 0)).toBe(0);
  });
});
