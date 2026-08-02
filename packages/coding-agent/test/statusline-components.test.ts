import { describe, expect, it } from "vitest";
import { clampLines, visibleWidth } from "../src/core/tui/width.ts";
import { renderHud, type HudState } from "../src/core/tui/statusline/hud-render.ts";
import {
  defaultStatuslineSettings,
  readStatuslineSettings,
  resetStatuslineSettingsWarnings,
} from "../src/core/tui/statusline/statusline-state.ts";
import { gateTps, MAX_PLAUSIBLE_TPS, sanitizeTps } from "../src/core/tui/statusline/tempo.ts";

describe("package-owned statusline components", () => {
  it("renders a bounded HUD without an extension", () => {
    const state: HudState = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      contextPercent: 42,
      contextWindow: 100_000,
      contextMeter: true,
      overlayOpen: true,
    };

    const lines = clampLines(
      renderHud(state, Date.UTC(2026, 0, 1), 20).map((line) =>
        line.map((span) => span.text).join(""),
      ),
      20,
    );

    expect(lines).not.toHaveLength(0);
    expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  });

  it("keeps valid profile settings when one HUD key is malformed", () => {
    resetStatuslineSettingsWarnings();
    const warnings: string[] = [];
    const settings = readStatuslineSettings(
      { contextMeter: true, tempo: "yes", thresholds: { usage: { warn: 80, critical: 95 } } },
      { onBadKey: (warning) => warnings.push(warning) },
    );

    expect(settings.contextMeter).toBe(true);
    expect(settings.tempo).toBe(false);
    expect(settings.usageThresholds).toEqual({ warn: 80, critical: 95 });
    expect(warnings).toHaveLength(1);
    expect(defaultStatuslineSettings().usageLimit).toBe(false);
  });

  it("uses the package TPS safety gate", () => {
    expect(gateTps([{ at: 0, produced: 0 }, { at: 250, produced: 50 }], 0)).toEqual({
      tps: 200,
      branch: "fallback",
    });
    expect(sanitizeTps(MAX_PLAUSIBLE_TPS + 1, undefined)).toBeUndefined();
  });
});
