import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import { builtinThemes } from "../../../../apps/sypi/src/theme/themes/builtin.ts";
import { buildCatalog } from "../../../../apps/sypi/src/theme/registry.ts";
import { curve, durationMs, lerpCells } from "../../../../apps/sypi/src/ui/motion.ts";

const [theme] = buildCatalog(builtinThemes()).themes;
if (theme === undefined) throw new Error("no built-in theme");

describe("motion curves", () => {
  it("start at 0 and end at 1", () => {
    for (const kind of ["out", "in", "in-out", "spring"] as const) {
      expect(curve(kind, 0)).toBeCloseTo(0, 5);
      expect(curve(kind, 1)).toBeCloseTo(1, 5);
    }
  });

  it("enter fast and leave slowly: out is ahead of linear, in is behind it", () => {
    expect(curve("out", 0.3)).toBeGreaterThan(0.3);
    expect(curve("in", 0.3)).toBeLessThan(0.3);
  });

  it("let a spring overshoot a little and settle", () => {
    const peak = Math.max(...[0.5, 0.6, 0.7, 0.8, 0.9].map((t) => curve("spring", t)));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.15);
  });

  it("round to whole cells", () => {
    expect(lerpCells(2, 8, 0.5)).toBe(5);
    expect(lerpCells(3, 0, 0.9)).toBe(0);
  });
});

describe("durations", () => {
  it("come from the theme's three sizes, scaled by ui.motionScale", () => {
    expect(durationMs(theme, testConfig(), "micro")).toBe(theme.motion.micro);
    expect(durationMs(theme, testConfig({ ui: { motionScale: 200 } }), "large")).toBe(
      theme.motion.large * 2,
    );
    expect(durationMs(theme, testConfig({ ui: { motionScale: 0 } }), "standard")).toBe(0);
  });

  it("are zero under reduced motion", () => {
    expect(durationMs(theme, testConfig({ progress: { reduceMotion: true } }), "large")).toBe(0);
  });
});
