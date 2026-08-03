import { describe, expect, it } from "vitest";
import { clampLines, visibleWidth } from "../src/core/tui/width.ts";
import {
  renderHud,
  STATUSLINE_SEGMENT_IDS,
  type HudState,
  type Span,
} from "../src/core/tui/statusline/hud-render.ts";
import {
  defaultStatuslineSettings,
  readStatuslineSettings,
  resetStatuslineSettingsWarnings,
} from "../src/core/tui/statusline/statusline-state.ts";
import { gateTps, MAX_PLAUSIBLE_TPS, sanitizeTps } from "../src/core/tui/statusline/tempo.ts";

function lineText(lines: Span[][], index: number): string {
  return lines[index]?.map((span) => span.text).join("") ?? "";
}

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

  it("parses the profile order whitelist, dedupes, and drops unknown ids", () => {
    resetStatuslineSettingsWarnings();
    const warnings: string[] = [];
    const settings = readStatuslineSettings(
      { order: ["dir", "cost", "model", "cost", "bogus", 7] },
      { onBadKey: (warning) => warnings.push(warning) },
    );

    expect(settings.order).toEqual(["dir", "cost", "model"]);
    expect(warnings).toHaveLength(1);
    expect(readStatuslineSettings({}).order).toEqual([]);
    expect(readStatuslineSettings({ order: "cost" }).order).toEqual([]);
    expect(STATUSLINE_SEGMENT_IDS).toHaveLength(21);
  });

  it("renders the plan-mode segment only while the mode is active", () => {
    const base: HudState = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      dir: "~/work",
    };
    const now = Date.UTC(2026, 0, 1);
    const soft = (state: HudState): string => lineText(renderHud(state, now, 160), 1);
    expect(soft(base)).not.toContain("plan");
    expect(soft({ ...base, planMode: true })).toContain("plan");
  });

  it("renders profile-ordered segments and hides unlisted ones", () => {
    const base: HudState = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      branch: "main",
      unpushed: 2,
      costUsd: 1.23,
      tokensUp: 4000,
      tokensDown: 1000,
      dir: "~/work",
      sessionStartMs: Date.UTC(2026, 0, 1),
    };
    const now = Date.UTC(2026, 0, 1, 0, 1, 0);

    const defaultLines = renderHud(base, now, 160);
    const defaultCell = lineText(defaultLines, 0);
    const defaultSoft = lineText(defaultLines, 1);
    // built-in order: model before branch before profile on line 1
    expect(defaultCell.indexOf("test-model")).toBeLessThan(defaultCell.indexOf("main"));
    expect(defaultCell.indexOf("main")).toBeLessThan(defaultCell.indexOf("personal"));
    // cost (sticky) leads line 2, tokens before elapsed before dir
    expect(defaultSoft.indexOf("$1.23")).toBeLessThan(defaultSoft.indexOf("↑4.0k"));
    expect(defaultSoft.indexOf("↑4.0k")).toBeLessThan(defaultSoft.indexOf("1m"));
    expect(defaultSoft.indexOf("1m")).toBeLessThan(defaultSoft.indexOf("~/work"));

    const reordered: HudState = {
      ...base,
      order: ["dir", "cost", "model"],
    };
    const lines = renderHud(reordered, now, 160);
    // whitelist: only model survives on line 1; dir then cost on line 2
    expect(lineText(lines, 0)).toContain("test-model");
    expect(lineText(lines, 0)).not.toContain("main");
    expect(lineText(lines, 0)).not.toContain("personal");
    const soft = lineText(lines, 1);
    expect(soft.indexOf("~/work")).toBeLessThan(soft.indexOf("$1.23"));
    expect(soft).not.toContain("↑4.0k");
    expect(soft).not.toContain("<1m");
  });

  it("uses the package TPS safety gate", () => {
    expect(
      gateTps(
        [
          { at: 0, produced: 0 },
          { at: 250, produced: 50 },
        ],
        0,
      ),
    ).toEqual({
      tps: 200,
      branch: "fallback",
    });
    expect(sanitizeTps(MAX_PLAUSIBLE_TPS + 1, undefined)).toBeUndefined();
  });
});
