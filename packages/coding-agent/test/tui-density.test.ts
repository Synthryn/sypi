import { describe, expect, it } from "vitest";
import {
  DEFAULT_DENSITY,
  densityLevel,
  densityMetrics,
  effectiveDensity,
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

describe("transcript density metrics", () => {
  it("charges frame chrome only where a frame is drawn", () => {
    expect(densityMetrics("carded")).toEqual({
      framed: true,
      chromeRows: 2,
      gapRows: 1,
      inset: 2,
    });
    expect(densityMetrics("compact")).toEqual({
      framed: false,
      chromeRows: 0,
      gapRows: 1,
      inset: 2,
    });
    expect(densityMetrics("dense")).toEqual({
      framed: false,
      chromeRows: 0,
      gapRows: 0,
      inset: 0,
    });
  });
});
