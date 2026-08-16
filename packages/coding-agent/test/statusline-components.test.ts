import { describe, expect, it } from "vitest";
import { clampLines, visibleWidth } from "../src/core/tui/width.ts";
import {
  ICONS,
  formatTokens,
  renderHud,
  renderHudLayout,
  STATUSLINE_SEGMENT_IDS,
  type HudState,
  type Segment,
  type Span,
} from "../src/core/tui/statusline/hud-render.ts";
import { wrapSegments } from "../src/core/tui/statusline/hud-layout.ts";
import { WORKING_FRAME_TOKENS } from "../src/core/tui/statusline/tool-signals.ts";
import {
  buildState,
  defaultStatuslineSettings,
  readStatuslineSettings,
  resetStatuslineSettingsWarnings,
  type StatuslineCommandRunner,
} from "../src/core/tui/statusline/statusline-state.ts";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import { gateTps, MAX_PLAUSIBLE_TPS, sanitizeTps } from "../src/core/tui/statusline/tempo.ts";

function statuslineContext(model: ExtensionContext["model"]): ExtensionContext {
  return {
    model,
    cwd: "/tmp/statusline-test",
    activeProfileName: "personal",
    sessionManager: { getEntries: () => [], getHeader: () => undefined },
    modelRegistry: { find: () => undefined, isUsingOAuth: () => false },
    getContextUsage: () => undefined,
  } as unknown as ExtensionContext;
}

function lineText(lines: Span[][], index: number): string {
  return lines[index]?.map((span) => span.text).join("") ?? "";
}

describe("package-owned statusline components", () => {
  it("measures each segment once while wrapping a row", () => {
    let spanReads = 0;
    const segments: Segment[] = Array.from({ length: 20 }, () => ({
      get spans(): Span[] {
        spanReads += 1;
        return [{ color: "text", text: "cell" }];
      },
    }));

    expect(wrapSegments(segments, 200, " | ")).toHaveLength(1);
    expect(spanReads).toBe(segments.length);
  });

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

  it("keeps the narrow HUD to one row so the transcript retains space", () => {
    const lines = renderHud(
      {
        modelName: "mock-model",
        profile: "personal",
        contextPercent: 0,
        contextWindow: 200_000,
        usage: [],
      },
      Date.UTC(2026, 0, 1),
      20,
    ).map((line) => line.map((span) => span.text).join(""));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("mock-mo");
    expect(lines[0]).toContain(" | ");
    expect(visibleWidth(lines[0] ?? "")).toBeLessThanOrEqual(20);
  });

  it("derives exact quick-control regions from the rendered spans", () => {
    const layout = renderHudLayout(
      {
        modelName: "mock-model",
        effort: "high",
        profile: "personal",
        contextPercent: 42,
        contextWindow: 200_000,
        costUsd: 1.25,
        sessionMode: "plan",
        usage: [],
      },
      Date.UTC(2026, 0, 1),
      160,
    );

    expect(new Set(layout.regions.map((region) => region.action))).toEqual(
      new Set(["model", "effort", "profile", "context", "usage", "plan"]),
    );
    expect(
      layout.regions.every(
        (region) => region.column >= 0 && region.width > 0 && region.column + region.width <= 160,
      ),
    ).toBe(true);
  });

  it("keeps primary footer labels readable without private-use glyphs", () => {
    const now = Date.UTC(2026, 0, 1);
    const lines = renderHud(
      {
        modelName: "no model | /model",
        profile: "trusted",
        usage: [],
        contextPercent: 0,
        contextWindow: 200_000,
        branch: "deepseek/cleanup",
        unpushed: 33,
        sessionStartMs: now,
      },
      now,
      160,
    );
    const text = lines.map((line) => line.map((span) => span.text).join(""));
    const allText = text.join("\n");

    expect(text[0]).toContain(`${ICONS.context} 0% 200k`);
    expect(text[0]).toContain(`${ICONS.branch} deepseek/cleanup`);
    expect(text[0]).toContain("↑33");
    expect(text[0]).toContain(`${ICONS.elapsed} <1m`);
    expect(allText).not.toMatch(/[\uE000-\uF8FF]/);
    expect(allText).not.toContain("·");
    expect(allText).not.toContain("▏");
  });

  it("uses spare primary-row width for elapsed time and directory", () => {
    const now = Date.UTC(2026, 0, 1, 0, 1, 0);
    const lines = renderHud(
      {
        modelName: "no model | /model",
        profile: "trusted",
        usage: [],
        contextPercent: 0,
        contextWindow: 200_000,
        sessionStartMs: now - 60_000,
        dir: "~/work/sypi",
      },
      now,
      100,
    ).map((line) => line.map((span) => span.text).join(""));

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`${ICONS.profile} trusted`);
    expect(lines[0]).toContain(`${ICONS.elapsed} 1m`);
    expect(lines[0]).toContain(`${ICONS.directory} ~/work/sypi`);
    expect(visibleWidth(lines[0] ?? "")).toBeLessThanOrEqual(100);
  });

  it("packs session metadata as space permits", () => {
    const now = Date.UTC(2026, 0, 1, 0, 1, 0);
    const state: HudState = {
      modelName: "no model | /model",
      profile: "trusted",
      usage: [],
      contextPercent: 0,
      contextWindow: 200_000,
      sessionStartMs: now - 60_000,
      dir: "~/work/sypi",
      sessionMode: "auto",
    };

    for (const columns of [80, 100, 120, 160]) {
      const lines = renderHud(state, now, columns).map((line) =>
        line.map((span) => span.text).join(""),
      );
      const text = lines.join("\n");
      expect(text).toContain(`${ICONS.modeAuto} auto`);
      expect(text).not.toContain("no prompts");
      expect(text).toContain(`${ICONS.elapsed} 1m`);
      expect(text).toContain(`${ICONS.directory} ~/work/sypi`);
      expect(text).not.toContain("·");
      expect(text).not.toContain("▏");
      expect(lines.every((line) => visibleWidth(line) <= columns)).toBe(true);
      expect(columns < 100 || lines[0]?.includes(`${ICONS.modeAuto} auto`)).toBe(true);
      expect(columns < 120 || lines[0]?.includes(`${ICONS.directory} ~/work/sypi`)).toBe(true);
    }
  });

  it("uses icon-first labels for the default HUD vocabulary", () => {
    const now = Date.UTC(2026, 0, 1);
    const lines = renderHud(
      {
        modelName: "test-model",
        effort: "low",
        profile: "personal",
        usage: [],
        contextPercent: 42,
        contextWindow: 200_000,
        branch: "main",
        costUsd: 1.23,
        cacheHitPercent: 87,
        tokensUp: 4000,
        tokensDown: 1000,
        sessionStartMs: now,
        dir: "~/work",
      },
      now,
      160,
    ).map((line) => line.map((span) => span.text).join(""));

    const allText = lines.join("\n");
    expect(allText).toContain(`${ICONS.context} 42% 200k`);
    expect(allText).toContain(`${ICONS.branch} main`);
    expect(allText).toContain(`${ICONS.profile} personal`);
    expect(allText).toContain(`${ICONS.cache} 87%`);
    expect(allText).toContain(`↑4.0k ${ICONS.tokensDown} ↓1.0k`);
    expect(allText).toContain(`${ICONS.elapsed} <1m`);
    expect(allText).not.toContain(" session");
    expect(allText).not.toContain("cache ");
    expect(allText).not.toContain("elapsed ");
  });

  it("keeps separators distinct from adjacent status colors", () => {
    const lines = renderHud(
      {
        modelName: "test-model",
        effort: "high",
        profile: "trusted",
        usage: [],
        sessionMode: "normal",
      },
      Date.UTC(2026, 0, 1),
      160,
    );
    const spans = lines.flat();
    const separators = spans.filter((span) => span.text.includes("|"));

    expect(separators.length).toBeGreaterThan(0);
    expect(separators.every((span) => span.color === "borderMuted")).toBe(true);
    expect(spans.some((span) => span.text === " | " && span.color === "borderMuted")).toBe(true);
    expect(spans.find((span) => span.text === `${ICONS.modeNormal} normal`)?.color).toBe("muted");
    expect(spans.some((span) => span.text.includes("asks"))).toBe(false);
    expect(spans.some((span) => span.text.includes("no prompts"))).toBe(false);
    expect(spans.some((span) => span.text.includes("read-only"))).toBe(false);
  });

  it("keeps persistent statuses out of the HUD footer", () => {
    const lines = renderHud(
      {
        modelName: "test-model",
        profile: "personal",
        usage: [],
      },
      Date.UTC(2026, 0, 1),
      160,
    ).map((line) => line.map((span) => span.text).join(""));

    expect(lines.join("\n")).not.toContain("caffeinate: display awake");
    expect(lines.join("\n")).not.toContain("sqlite-vec: fallback pure-js");
    expect(lines.every((line) => visibleWidth(line) <= 160)).toBe(true);
  });

  it("fits the HUD into two stable rows instead of wrapping overflow", () => {
    const now = Date.UTC(2026, 0, 1, 0, 1, 0);
    const lines = renderHud(
      {
        modelName: "test-model",
        profile: "personal",
        usage: [],
        contextPercent: 42,
        contextWindow: 200_000,
        branch: "feature/statusline",
        unpushed: 2,
        diff: { files: 3, insertions: 24, deletions: 6 },
        costUsd: 1.23,
        tokensUp: 4000,
        tokensDown: 1000,
        dir: "~/work/sypi",
        sessionStartMs: now - 60_000,
      },
      now,
      42,
    ).map((line) => line.map((span) => span.text).join(""));

    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines.every((line) => visibleWidth(line) <= 42)).toBe(true);
    expect(lines[0]).toContain(`${ICONS.profile} personal`);
    expect(lines[0]).not.toContain("feature/statusline");
    expect(lines[1]).toContain("$1.23");
    expect(lines.every((line) => !line.startsWith(" | "))).toBe(true);
  });

  it("keeps each provider usage row separate", () => {
    const now = Date.UTC(2026, 0, 1);
    const lines = renderHud(
      {
        modelName: "test-model",
        profile: "personal",
        usage: [
          {
            label: "Claude",
            icon: ICONS.claude,
            observedAt: now,
            wasStale: false,
            windows: [
              { label: "5h", utilization: 50 },
              { label: "7d", utilization: 20 },
            ],
          },
          {
            label: "OpenAI",
            icon: ICONS.openai,
            observedAt: now,
            wasStale: false,
            windows: [
              { label: "5h", utilization: 50 },
              { label: "7d", utilization: 20 },
            ],
          },
          {
            label: "Grok",
            icon: ICONS.grok,
            observedAt: now,
            wasStale: false,
            windows: [
              { label: "5h", utilization: 50 },
              { label: "7d", utilization: 20 },
            ],
          },
        ],
        costUsd: 1.23,
        cacheHitPercent: 87,
        tokensUp: 4000,
        tokensDown: 1000,
        sessionStartMs: now,
        dir: "~/work/sypi",
        order: ["cost", "cache", "tokens", "usage", "elapsed", "dir"],
      },
      now,
      160,
    ).map((line) => line.map((span) => span.text).join(""));

    const providerLines = lines.filter((line) =>
      [ICONS.claude, ICONS.openai, ICONS.grok].some((icon) => line.includes(icon)),
    );
    expect(providerLines).toHaveLength(3);
    expect(providerLines.every((line) => line.includes("5h") && line.includes("7d"))).toBe(true);
    expect(providerLines[0]).toContain("Claude");
    expect(providerLines[1]).toContain("OpenAI");
    expect(providerLines[2]).toContain("Grok");
    expect(lines.join("\n")).not.toContain("·");
  });

  it("keeps provider names when the labeled usage row fits", () => {
    const now = Date.UTC(2026, 0, 1);
    const lines = renderHud(
      {
        modelName: "test-model",
        profile: "personal",
        usage: [
          {
            label: "Claude",
            icon: ICONS.claude,
            observedAt: now,
            wasStale: false,
            windows: [{ label: "5h", utilization: 50 }],
          },
          {
            label: "OpenAI",
            icon: ICONS.openai,
            observedAt: now,
            wasStale: false,
            windows: [{ label: "5h", utilization: 20 }],
          },
        ],
        order: ["usage"],
      },
      now,
      240,
    ).map((line) => line.map((span) => span.text).join(""));

    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Claude");
    expect(lines[1]).toContain("OpenAI");
  });

  it("reserves warning color for cautionary statusline state", () => {
    const lines = renderHud(
      {
        modelName: "test-model",
        profile: "personal",
        usage: [],
        branch: "main",
        unpushed: 2,
        agentsPill: "2 agents live",
        egress: { count: 1, newHost: "example.com" },
        sessionMode: "plan",
      },
      Date.UTC(2026, 0, 1),
      160,
    ).flat();
    const colorOf = (text: string): Span["color"] | undefined =>
      lines.find((span) => span.text.includes(text))?.color;

    expect(colorOf("↑2")).toBe("accent");
    expect(colorOf("2 agents live")).toBe("accent");
    expect(colorOf("!example.com")).toBe("warning");
    expect(colorOf("plan")).toBe("warning");
    expect(WORKING_FRAME_TOKENS).not.toContain("warning");
  });

  it("hints '/model' instead of leaking the unknown-model sentinel", async () => {
    const runner = {
      exec: () => Promise.reject(new Error("probes must be deferred")),
    } as unknown as StatuslineCommandRunner;
    const live = {
      now: Date.UTC(2026, 0, 1),
      settings: defaultStatuslineSettings(),
      effort: "off",
      deferExpensive: true,
    };

    const sentinel = await buildState(
      runner,
      statuslineContext({
        provider: "unknown",
        id: "unknown",
        api: "unknown",
        name: "unknown",
      } as never),
      live,
    );
    expect(sentinel.modelName).toBe("no model | /model");
    expect(sentinel.effort).toBeUndefined();

    const real = await buildState(
      runner,
      statuslineContext({
        provider: "anthropic",
        id: "m-1",
        api: "messages",
        name: "M One",
      } as never),
      live,
    );
    expect(real.modelName).toBe("M One");
    expect(real.effort).toBe("off");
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

  it("renders all three session modes", () => {
    const base: HudState = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      dir: "~/work",
    };
    const now = Date.UTC(2026, 0, 1);
    const soft = (state: HudState): string =>
      renderHud(state, now, 160)
        .flat()
        .map((span) => span.text)
        .join("");
    expect(soft({ ...base, sessionMode: "normal" })).toContain(`${ICONS.modeNormal} normal`);
    expect(soft({ ...base, sessionMode: "plan" })).toContain(`${ICONS.modePlan} plan`);
    expect(soft({ ...base, sessionMode: "auto" })).toContain(`${ICONS.modeAuto} auto`);
    expect(soft({ ...base, sessionMode: "normal" })).not.toContain("asks");
    expect(soft({ ...base, sessionMode: "plan" })).not.toContain("read-only");
    expect(soft({ ...base, sessionMode: "auto" })).not.toContain("no prompts");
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
    const defaultText = defaultLines
      .flat()
      .map((span) => span.text)
      .join("\n");
    // built-in order: model before branch before profile on line 1
    expect(defaultCell.indexOf("test-model")).toBeLessThan(defaultCell.indexOf("main"));
    expect(defaultCell.indexOf("main")).toBeLessThan(defaultCell.indexOf("personal"));
    // The configured soft order remains stable even when the segments share
    // the spare primary row.
    expect(defaultText.indexOf("$1.23")).toBeLessThan(defaultText.indexOf("↑4.0k"));
    expect(defaultText.indexOf("1m")).toBeLessThan(defaultText.indexOf("~/work"));

    const reordered: HudState = {
      ...base,
      order: ["dir", "cost", "model"],
    };
    const lines = renderHud(reordered, now, 160);
    // whitelist: only model, dir, and cost survive, in the configured order.
    const reorderedText = lines
      .flat()
      .map((span) => span.text)
      .join("\n");
    expect(reorderedText).toContain("test-model");
    expect(reorderedText).not.toContain("main");
    expect(reorderedText).not.toContain("personal");
    expect(reorderedText.indexOf("~/work")).toBeLessThan(reorderedText.indexOf("$1.23"));
    expect(reorderedText).not.toContain("↑4.0k");
    expect(reorderedText).not.toContain("<1m");
  });

  it("omits a HUD line whose segments are all unlisted, rather than a blank row", () => {
    const base: HudState = {
      modelName: "test-model",
      profile: "personal",
      usage: [],
      costUsd: 1.2,
      dir: "~/work",
    };
    const now = Date.UTC(2026, 0, 1);
    const text = (state: HudState): string[] =>
      renderHud(state, now, 160).map((line) => line.map((span) => span.text).join(""));

    // Only line-2 ids: the (empty) chip row must not take a row of its own.
    const softOnly = text({ ...base, order: ["cost", "dir"] });
    expect(softOnly).toHaveLength(1);
    expect(softOnly[0]).toContain("$1.20");
    expect(softOnly[0]).toContain("~/work");

    // Only line-1 ids: same, with the empty soft row dropped.
    const cellsOnly = text({ ...base, order: ["model"] });
    expect(cellsOnly).toHaveLength(1);
    expect(cellsOnly[0]).toContain("test-model");

    // Spare width lets the metadata follow the primary cell on the same row.
    expect(text({ ...base, order: ["model", "cost"] })).toHaveLength(1);

    // Nothing listed at all renders nothing — no rule row on its own either.
    expect(text({ ...base, order: ["none"], overlayOpen: true })).toEqual([]);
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

describe("formatTokens", () => {
  it("is the one spelling every surface shows, including above 10M", () => {
    expect(formatTokens(614)).toBe("614");
    expect(formatTokens(1_200)).toBe("1.2k");
    expect(formatTokens(340_000)).toBe("340k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    // The deleted src/utils copy rounded here and printed "12M"; /cost and the
    // statusline must not disagree about the same number.
    expect(formatTokens(12_000_000)).toBe("12.0M");
  });
});
