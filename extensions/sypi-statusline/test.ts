import {
  existsSync,
  mkdtempSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionContext, ExtensionUIContext, Theme } from "@synthryn/sypi-coding-agent";
import {
  boardWithSeparator,
  cacheHitPercent,
  clampLines,
  contextFillLevel,
  contextFillPercent,
  profilePath,
  resetExtConfigWarnings,
  resetOpenBoards,
  visibleWidth,
  writeProfile,
  writeState,
  type ProviderUsage,
  type SessionTotals,
} from "../../core/index.ts";
import {
  gateTps,
  MAX_PLAUSIBLE_TPS,
  modelTpsCap,
  sanitizeTps,
  STALL_MS,
  TempoLedger,
  TPS_NONE,
} from "./tempo.ts";
import statusline, {
  bar,
  autoThemeName,
  barCells,
  clearDiffCache,
  clearGitStatusCache,
  clearThemeAssetCache,
  contextColor,
  createTpsHold,
  DEFAULT_CONTEXT_THRESHOLDS,
  DEFAULT_USAGE_THRESHOLDS,
  defaultStatuslineSettings,
  extractFollow,
  extractHosts,
  formatElapsed,
  formatLatency,
  formatReset,
  formatTokens,
  ICONS,
  inlineBarCells,
  installMapleTheme,
  paint,
  parseShortstat,
  providerRow,
  readActiveAgent,
  readFuckit,
  readStatuslineSettings,
  readSubagentActive,
  readSubagentTps,
  readThinkingLevel,
  readUltracode,
  renderHud,
  renderLogo,
  seedMapleTheme,
  supportsTrueColor,
  thresholdColor,
  toolLabel,
  usageColor,
  usagePeak,
  warningsRow,
  WORKING_FRAME_TOKENS,
  formatDuration,
  tempoSpans,
  type HudState,
  type HudStyle,
  type HudTempo,
  type Span,
} from "./index.ts";

const NOW = Date.parse("2026-07-13T12:00:00Z");

function usage(five: number, seven: number | undefined, resetsAt?: string): ProviderUsage {
  return {
    fetchedAt: NOW,
    fiveHour: { utilization: five, ...(resetsAt !== undefined ? { resetsAt } : {}) },
    ...(seven !== undefined ? { sevenDay: { utilization: seven } } : {}),
  };
}

/** Plain text of a span line (colors stripped). */
function text(spans: Span[]): string {
  return spans.map((span) => span.text).join("");
}

function texts(lines: Span[][]): string[] {
  return lines.map(text);
}

/** Marker style so painted output shows which theme token colored each span. */
const markerStyle: HudStyle = { fg: (color, t) => `«${color}:${t}»` };

const vars = (v: unknown): Record<string, unknown> => (v as { vars: Record<string, unknown> }).vars;
const colors = (v: unknown): Record<string, unknown> =>
  (v as { colors: Record<string, unknown> }).colors;

describe("sypi-statusline pure rendering", () => {
  it("draws width-sized utilization bars", () => {
    expect(bar(0)).toBe("░░░░░");
    expect(bar(42)).toBe("▓▓░░░");
    expect(bar(100)).toBe("▓▓▓▓▓");
    expect(bar(50, 10)).toBe("▓▓▓▓▓░░░░░");
    expect(bar(100, 8)).toBe("▓▓▓▓▓▓▓▓");
  });

  it("scales bar cells with terminal width, clamped to [5, 20]", () => {
    expect(barCells(80)).toBe(7);
    expect(barCells(120)).toBe(10);
    expect(barCells(200)).toBe(17);
    expect(barCells(30)).toBe(5); // clamp min
    expect(barCells(400)).toBe(20); // clamp max
  });

  it("scales inline (line-2) bar cells with terminal width, clamped to [4, 8]", () => {
    expect(inlineBarCells(60)).toBe(4); // clamp min
    expect(inlineBarCells(120)).toBe(5);
    expect(inlineBarCells(200)).toBe(8); // clamp max
  });

  it("formats reset time with a spaced reset icon", () => {
    expect(formatReset("2026-07-13T14:04:00Z", NOW)).toBe(`${ICONS.reset} 2h04`);
    expect(formatReset("2026-07-13T12:40:00Z", NOW)).toBe(`${ICONS.reset} 40m`);
    expect(formatReset("2026-07-13T11:00:00Z", NOW)).toBe(`${ICONS.reset} now`);
    expect(formatReset(undefined, NOW)).toBe("");
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1200)).toBe("1.2k");
    expect(formatTokens(340_000)).toBe("340k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
  });

  it("formats session elapsed time", () => {
    expect(formatElapsed(30_000)).toBe("<1m");
    expect(formatElapsed(23 * 60_000)).toBe("23m");
    expect(formatElapsed(83 * 60_000)).toBe("1h23m");
    expect(formatElapsed(Number.NaN)).toBe("<1m");
  });

  it("holds the last tok/s for the window after streaming stops, then drops it", () => {
    const hold = createTpsHold(10_000);
    // a live rate is echoed and remembered
    expect(hold.value(412, 1_000)).toBe(412);
    // idle: within the hold window the last rate stays visible…
    expect(hold.value(undefined, 6_000)).toBe(412);
    expect(hold.value(undefined, 11_000)).toBe(412); // exactly 10s later — boundary held
    // …then it drops once the window lapses
    expect(hold.value(undefined, 11_001)).toBeUndefined();
    expect(hold.value(undefined, 20_000)).toBeUndefined();
  });

  it("re-arms the hold window on a fresh live sample", () => {
    const hold = createTpsHold(10_000);
    hold.value(100, 1_000);
    expect(hold.value(undefined, 5_000)).toBe(100); // held from the t=1s sample
    expect(hold.value(300, 6_000)).toBe(300); // new live sample re-arms the window
    expect(hold.value(undefined, 15_000)).toBe(300); // 9s after t=6s — still held
    expect(hold.value(undefined, 16_001)).toBeUndefined(); // >10s past t=6s — dropped
  });

  it("maps utilization and context levels to theme tokens", () => {
    expect(usageColor(42)).toBe("success");
    expect(usageColor(74)).toBe("warning");
    expect(usageColor(92)).toBe("error");
    expect(contextColor(50)).toBe("success");
    expect(contextColor(70)).toBe("warning");
    expect(contextColor(90)).toBe("error");
  });

  it("renders a full provider row (icon, wide bars) and omits 7d when absent", () => {
    const row = providerRow("Claude", ICONS.claude, usage(42, 18, "2026-07-13T14:04:00Z"), NOW, 5);
    const flat = text(row);
    expect(flat).toContain(`${ICONS.claude} Claude`);
    expect(flat).toContain("5h ▓▓░░░ 42%");
    expect(flat).toContain("7d ▓░░░░ 18%");
    expect(flat).toContain(`${ICONS.reset} 2h04`);
    const bars = row.filter((span) => span.text.includes("▓") || span.text.includes("░"));
    expect(bars.every((span) => span.color === "success")).toBe(true);

    const noSeven = text(
      providerRow("Grok", ICONS.grok, usage(61, undefined, "2026-07-13T12:40:00Z"), NOW, 5),
    );
    expect(noSeven).not.toContain("7d");
    expect(noSeven).toContain("5h ▓▓▓░░ 61%");
  });

  it("colors bars by utilization level", () => {
    const hot = providerRow("Claude", ICONS.claude, usage(92, undefined), NOW, 5);
    const barSpan = hot.find((span) => span.text.includes("▓"));
    expect(barSpan?.color).toBe("error");
  });

  it("renders the compact provider form: no icon, no inner ·, no reset — bars survive", () => {
    const compact = text(
      providerRow("Claude", ICONS.claude, usage(42, 18, "2026-07-13T14:00:00Z"), NOW, 4, true),
    );
    expect(compact).toBe("Claude 5h ▓▓░░ 42% 7d ▓░░░ 18%");
    expect(compact).not.toContain(ICONS.claude);
    expect(compact).not.toContain(ICONS.reset);
  });

  const base: HudState = {
    modelName: "Opus",
    contextPercent: 37,
    tokensUp: 1200,
    tokensDown: 800,
    costUsd: 0.42,
    profile: "work",
    dir: "~/proj",
    branch: "main",
    unpushed: 2,
    goal: "ship v1",
    usage: [
      { label: "Claude", icon: ICONS.claude, usage: usage(42, 18, "2026-07-13T14:04:00Z") },
      { label: "OpenAI", icon: ICONS.openai, usage: usage(8, undefined, "2026-07-13T16:00:00Z") },
      { label: "Grok", icon: ICONS.grok, usage: usage(61, undefined, "2026-07-13T12:40:00Z") },
    ],
  };

  it("builds the two-line segmented HUD: hard cells on line 1, soft groups on line 2", () => {
    const lines = texts(renderHud(base, NOW, 240));
    expect(lines).toHaveLength(2);
    // line 1 — hard cells: model ▏ ctx ▏ branch ▏ profile
    expect(lines[0]).toContain("Opus");
    expect(lines[0]).toContain("ctx 37%");
    expect(lines[0]).toContain("main");
    expect(lines[0]).toContain("↑2");
    expect(lines[0]).toContain("work");
    expect(lines[0]).toContain("▏");
    // line 2 — $cost · ↑/↓ tokens · provider bars · goal · cwd
    expect(lines[1]).toContain("$0.42 session");
    expect(lines[1]).toContain("↑1.2k ↓800");
    expect(lines[1]).toContain("Claude");
    expect(lines[1]).toContain("5h ");
    expect(lines[1]).toContain("7d ");
    expect(lines[1]).toContain("Grok");
    expect(lines[1]).toContain("ship v1");
    expect(lines[1]).toContain("~/proj");
  });

  it("degrades by width: 60 columns drops the agents pill and cwd first, keeps $/cache/bars", () => {
    const state: HudState = {
      ...base,
      effort: "high",
      contextWindow: 1_000_000,
      tps: 412,
      subagentTps: 1200,
      cacheHitPercent: 75,
      agentsPill: `${ICONS.agent} 2 agents`,
      usage: [
        { label: "Claude", icon: ICONS.claude, usage: usage(42, 18, "2026-07-13T14:04:00Z") },
      ],
    };
    const wide = texts(renderHud(state, NOW, 240));
    expect(wide[0]).toContain("2 agents");
    expect(wide[1]).toContain("~/proj");

    const lines = texts(renderHud(state, NOW, 60));
    expect(lines).toHaveLength(2);
    // dropped right-to-left: the agents pill (line 1) and cwd (line 2) go first
    expect(lines[0]).not.toContain("2 agents");
    expect(lines[1]).not.toContain("~/proj");
    // user-explicit survivors: session cost, cache hit-rate, 5h AND 7d bars
    expect(lines[1]).toContain("$0.42");
    expect(lines[1]).toContain("cache 75%");
    expect(lines[1]).toContain("5h ");
    expect(lines[1]).toContain("7d ");
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(60);
  });

  it("grows provider bars as the terminal widens", () => {
    const barRun = (columns: number): number => {
      const line = texts(renderHud(base, NOW, columns))[1] ?? "";
      const run = /[▓░]+/.exec(line);
      return run !== null ? run[0].length : 0;
    };
    expect(barRun(200)).toBeGreaterThan(barRun(120));
    expect(barRun(120)).toBeGreaterThan(barRun(80));
  });

  // Regression: spawning subagents added the `(+N)` subagent-TPS suffix to
  // line 1, pushing it from 115 to 116 columns — one over the terminal — and
  // Pi's renderer threw an uncaughtException. The footer component now clamps.
  const maximal: HudState = {
    ...base,
    effort: "high",
    cacheHitPercent: 100,
    tps: 42,
    subagentTps: 505,
    activeAgent: "reviewer",
    diff: { files: 7, insertions: 210, deletions: 34 },
  };

  it("clamps every painted HUD line to the terminal width at every width", () => {
    for (const width of [20, 40, 80, 115, 116, 200]) {
      const clamped = clampLines(paint(renderHud(maximal, NOW, width), markerStyle), width);
      for (const line of clamped) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("would overflow a tight width without the clamp (the crash it guards)", () => {
    const raw = paint(renderHud(maximal, NOW, 20), markerStyle);
    expect(raw.some((line) => visibleWidth(line) > 20)).toBe(true);
  });

  it("omits ↑N when nothing is unpushed and drops provider rows when unauthed", () => {
    const lines = texts(renderHud({ ...base, unpushed: 0, usage: [] }, NOW, 240));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("main");
    expect(lines[0]).not.toContain("↑");
  });

  it("renders effort, cache, tps(+subagents), diff, elapsed, and warning rows", () => {
    const state: HudState = {
      ...base,
      effort: "high",
      cacheHitPercent: 75,
      tps: 434,
      subagentTps: 456,
      diff: { files: 3, insertions: 42, deletions: 10 },
      sessionStartMs: NOW - 83 * 60_000,
      bypass: true,
      ultracode: true,
    };
    const flat = paint(renderHud(state, NOW, 240), markerStyle).join("\n");
    expect(flat).toContain("Opus»«muted: high»"); // effort rides the model cell
    expect(flat).toContain("cache 75%");
    expect(flat).toContain("434 tok/s (+456)");
    expect(flat).toContain(`${ICONS.elapsed} 1h23m`);
    expect(flat).toContain("+42");
    expect(flat).toContain("-10");
    expect(flat).toContain(`«error:${ICONS.warning} PERMISSIONS BYPASSED (/fuckit off)»`);
    expect(flat).toContain(`«accent:${ICONS.ultra} ULTRACODE»`);
  });

  it("shows the provider icon before the model and the context window size", () => {
    const lines = texts(
      renderHud({ ...base, modelIcon: ICONS.claude, contextWindow: 1_000_000 }, NOW, 240),
    );
    expect(lines[0]).toContain(`${ICONS.claude} Opus`);
    expect(lines[0]).toContain("ctx 37% 1.0M");
  });

  it("shows a subagent-only tps suffix and omits tps entirely when nothing streams", () => {
    expect(text(warningsRow(base))).toBe(""); // no warnings without bypass/ultracode
    // base has no tps → subagent activity alone still renders a rate suffix
    const subOnly = texts(renderHud({ ...base, subagentTps: 456 }, NOW, 240));
    expect(subOnly[0]).toContain("0 tok/s (+456)");
    const idle = texts(renderHud(base, NOW, 240));
    expect(idle[0]).not.toContain("tok/s");
  });

  it("paints spans with theme tokens (colored, theme-driven)", () => {
    const painted = paint(renderHud(base, NOW, 240), markerStyle);
    expect(painted[0]).toContain("«accent:Opus»");
    expect(painted[0]).toContain("«success:ctx 37%»");
    expect(painted[0]).toContain("«success:work»");
    expect(painted[0]).toContain("«warning: ↑2»");
    expect(painted[1]).toContain("«borderAccent: ship v1»");
    // line-2 separators are theme-dim soft dots, line-1 cells split on U+258F
    expect(painted[1]).toContain("«dim: · »");
    expect(painted[0]).toContain("«dim:▏»");
  });

  it("paints line-1 chips on the theme bg when the style provides one", () => {
    const bgStyle: HudStyle = {
      fg: (color, t) => `«${color}:${t}»`,
      bg: (color, t) => `‹${color}|${t}›`,
    };
    const painted = paint(renderHud(base, NOW, 240), bgStyle);
    expect(painted[0]).toContain("‹customMessageBg|«accent:Opus»›");
    // line 2 stays bg-free (soft groups, no chips)
    expect(painted[1]).not.toContain("‹");
  });

  it("escalates context color at 70% and 90%", () => {
    const warn = paint(renderHud({ ...base, contextPercent: 71 }, NOW, 240), markerStyle);
    expect(warn[0]).toContain("«warning:ctx 71%»");
    const err = paint(renderHud({ ...base, contextPercent: 91 }, NOW, 240), markerStyle);
    expect(err[0]).toContain("«error:ctx 91%»");
  });

  it("renders a separator rule above line 1 only when a board is open", () => {
    const open = texts(renderHud({ ...base, overlayOpen: true }, NOW, 80));
    expect(open[0]).toBe("─".repeat(80)); // full-width rule, then the two HUD lines
    expect(open[1]).toContain("Opus");
    const painted = paint(renderHud({ ...base, overlayOpen: true }, NOW, 80), markerStyle);
    expect(painted[0]).toBe(`«dim:${"─".repeat(80)}»`);
    // nothing open → no rule row
    const closed = texts(renderHud(base, NOW, 80));
    expect(closed[0]).not.toContain("─");
    expect(closed[0]).toContain("Opus");
  });

  it("renders the active-agent span only when present", () => {
    const painted = paint(renderHud({ ...base, activeAgent: "reviewer" }, NOW, 240), markerStyle);
    expect(painted[0]).toContain(`«accent:${ICONS.agent} reviewer»`);
    // any selected agent renders, including the neutral `general`.
    const general = paint(renderHud({ ...base, activeAgent: "general" }, NOW, 240), markerStyle);
    expect(general[0]).toContain(`«accent:${ICONS.agent} general»`);
    // absent → no active-agent span on line 1
    expect(paint(renderHud(base, NOW, 240), markerStyle)[0]).not.toContain(ICONS.agent);
  });

  it("labels the working indicator with a live tool verb", () => {
    expect(toolLabel("read", { path: "/x/manager.ts" })).toBe("Reading manager.ts");
    expect(toolLabel("edit", { path: "a/b.ts" })).toBe("Editing b.ts");
    expect(toolLabel("mystery", {})).toBe("mystery");
    // command values are never echoed — they can carry secrets into the footer
    expect(toolLabel("bash", { cmd: "npm test" })).toBe("Running");
    const secret = toolLabel("bash", { command: "mysql -uroot -phunter2 app_db" });
    expect(secret).toBe("Running");
    expect(secret).not.toContain("hunter2");
    // the amber pulse steps through theme tokens only — colors stay theme-driven
    expect(WORKING_FRAME_TOKENS.length).toBeGreaterThan(1);
  });

  // ── enhancement pack ────────────────────────────────────────────────

  it("thresholdColor maps a percent against tunable warn/critical", () => {
    const t = { warn: 70, critical: 90 };
    expect(thresholdColor(50, t)).toBe("success");
    expect(thresholdColor(70, t)).toBe("warning");
    expect(thresholdColor(90, t)).toBe("error");
    // a quieter night threshold pushes the warn/critical points up
    const quiet = { warn: 85, critical: 97 };
    expect(thresholdColor(80, quiet)).toBe("success");
    expect(thresholdColor(90, quiet)).toBe("warning");
    // the usage default reproduces the legacy usageColor split
    expect(thresholdColor(74, DEFAULT_USAGE_THRESHOLDS)).toBe(usageColor(74));
  });

  it("formatLatency scales ms → s → m s", () => {
    expect(formatLatency(420)).toBe("420ms");
    expect(formatLatency(3200)).toBe("3.2s");
    expect(formatLatency(63_000)).toBe("1m03s");
    expect(formatLatency(-5)).toBe("0ms");
  });

  it("usagePeak is the max utilization across all provider windows", () => {
    expect(
      usagePeak([
        { usage: usage(42, 18) },
        { usage: usage(8, undefined) },
        { usage: usage(61, undefined) },
      ]),
    ).toBe(61);
    // a 7d window can be the peak
    expect(usagePeak([{ usage: usage(10, 88) }])).toBe(88);
    expect(usagePeak([])).toBeUndefined();
  });

  it("extractHosts pulls hostnames only — never path/query/userinfo (secret-safe)", () => {
    expect(extractHosts({ url: "https://api.github.com/repos?token=abc" })).toEqual([
      "api.github.com",
    ]);
    // userinfo credentials are stripped — only the host survives
    expect(extractHosts({ command: "curl https://user:sk-secret@api.openai.com/v1" })).toEqual([
      "api.openai.com",
    ]);
    // multiple hosts, port dropped
    expect(
      extractHosts({ command: "git clone https://gitlab.com/x && curl http://example.org:8080/y" }),
    ).toEqual(["gitlab.com", "example.org"]);
    expect(extractHosts({ command: "npm test" })).toEqual([]);
    // a fake secret embedded in a query never leaks into the returned hosts
    const one = extractHosts({ url: "https://api.stripe.com/v1?key=sk-live-hunter2" });
    expect(one).toEqual(["api.stripe.com"]);
    expect(one.join("")).not.toContain("hunter2");
  });

  it("extractFollow surfaces basename[:line] only — never a full path or secrets", () => {
    expect(extractFollow({ path: "/repo/src/manager.ts", offset: 42 })).toBe("manager.ts:42");
    expect(extractFollow({ file_path: "a/b/config.json" })).toBe("config.json");
    expect(extractFollow({ path: "/x/f.ts", start_line: 7 })).toBe("f.ts:7");
    // a command-bearing tool with no file arg contributes nothing (no secret path)
    expect(extractFollow({ command: "mysql -phunter2" })).toBeUndefined();
    expect(extractFollow({})).toBeUndefined();
  });

  it("readStatuslineSettings parses toggles + thresholds defensively", () => {
    expect(defaultStatuslineSettings()).toEqual({
      tempo: false,
      latency: false,
      usageLimit: false,
      contextMeter: false,
      follow: false,
      egress: false,
      usageThresholds: DEFAULT_USAGE_THRESHOLDS,
      contextThresholds: DEFAULT_CONTEXT_THRESHOLDS,
    });
    const s = readStatuslineSettings({
      tempo: true,
      latency: true,
      egress: true,
      thresholds: { usage: { warn: 80, critical: 95 } },
    });
    expect(s.tempo).toBe(true);
    expect(s.latency).toBe(true);
    expect(s.egress).toBe(true);
    expect(s.usageLimit).toBe(false);
    expect(s.usageThresholds).toEqual({ warn: 80, critical: 95 });
    expect(s.contextThresholds).toEqual(DEFAULT_CONTEXT_THRESHOLDS); // unspecified → default
    // malformed input → all defaults, nothing throws
    expect(readStatuslineSettings(undefined)).toEqual(defaultStatuslineSettings());
    expect(readStatuslineSettings("nope")).toEqual(defaultStatuslineSettings());
    // partial threshold fields fall back per-field
    const partial = readStatuslineSettings({ thresholds: { context: { warn: 60 } } });
    expect(partial.contextThresholds).toEqual({
      warn: 60,
      critical: DEFAULT_CONTEXT_THRESHOLDS.critical,
    });
  });

  it("a mistyped key degrades that key only and warns once — siblings survive", () => {
    resetExtConfigWarnings();
    const warns: string[] = [];
    const bad = readStatuslineSettings(
      { latency: "yes", follow: 1, egress: true, thresholds: { usage: { warn: 80 } } },
      { onBadKey: (message) => warns.push(message) },
    );
    // mistyped keys fall to their defaults…
    expect(bad.latency).toBe(false);
    expect(bad.follow).toBe(false);
    // …while the valid siblings are still honored (never a zeroed block)
    expect(bad.egress).toBe(true);
    expect(bad.usageThresholds).toEqual({ warn: 80, critical: DEFAULT_USAGE_THRESHOLDS.critical });
    // one warning per bad key, naming it
    expect(warns).toHaveLength(2);
    expect(warns.join("\n")).toContain("statusline.latency");
    expect(warns.join("\n")).toContain("statusline.follow");
    resetExtConfigWarnings();
  });

  it("renders each segment, and drops each cleanly when its field is absent", () => {
    const full: HudState = {
      ...base,
      usagePeak: 61,
      usageThresholds: DEFAULT_USAGE_THRESHOLDS,
      contextMeter: true,
      contextThresholds: DEFAULT_CONTEXT_THRESHOLDS,
      follow: "manager.ts:42",
      lastTurnMs: 3200,
      egress: { count: 3, newHost: "api.new.com" },
    };
    const lines = texts(renderHud(full, NOW, 400));
    expect(lines[0]).toContain(`${ICONS.gauge} 61%`); // usage-limit pill
    expect(lines[0]).toContain(`${ICONS.follow} manager.ts:42`); // follow
    expect(lines[0]).toContain(`ctx ${bar(37)} 37%`); // context-rot meter (bar form)
    expect(lines[1]).toContain(`${ICONS.latency} 3.2s`); // last-turn latency
    expect(lines[1]).toContain(`${ICONS.egress} 3`); // egress host count
    expect(lines[1]).toContain("!api.new.com"); // first-seen host flagged

    // base carries none of the enhancement-pack fields → none of the segments render, and
    // the context cell stays in its bare (non-meter) form.
    const off = texts(renderHud(base, NOW, 400));
    expect(off[0]).not.toContain(ICONS.gauge);
    expect(off[0]).not.toContain(ICONS.follow);
    expect(off[1]).not.toContain(ICONS.latency);
    expect(off[1]).not.toContain(ICONS.egress);
    expect(off[0]).toContain("ctx 37%");
    expect(off[0]).not.toContain(`ctx ${bar(37)}`);
  });

  it("the egress ledger omits the flag when the latest host is already seen", () => {
    const flagged = texts(
      renderHud({ ...base, egress: { count: 2, newHost: "new.host" } }, NOW, 400),
    );
    expect(flagged[1]).toContain(`${ICONS.egress} 2 !new.host`);
    const quiet = texts(renderHud({ ...base, egress: { count: 2 } }, NOW, 400));
    expect(quiet[1]).toContain(`${ICONS.egress} 2`);
    expect(quiet[1]).not.toContain("!");
  });

  it("per-segment thresholds drive the pill + meter color so a night profile runs quieter", () => {
    const loud: HudState = {
      ...base,
      contextPercent: 82,
      usagePeak: 82,
      usageThresholds: { warn: 70, critical: 90 },
      contextMeter: true,
      contextThresholds: { warn: 70, critical: 90 },
    };
    const warn = paint(renderHud(loud, NOW, 400), markerStyle);
    expect(warn[0]).toContain(`«warning:${ICONS.gauge} 82%»`);
    expect(warn[0]).toContain(`«warning:ctx ${bar(82)} 82%»`);

    // the same 82% under a quieter night threshold stays green
    const quiet: HudState = {
      ...loud,
      usageThresholds: { warn: 85, critical: 97 },
      contextThresholds: { warn: 85, critical: 97 },
    };
    const calm = paint(renderHud(quiet, NOW, 400), markerStyle);
    expect(calm[0]).toContain(`«success:${ICONS.gauge} 82%»`);
    expect(calm[0]).toContain(`«success:ctx ${bar(82)} 82%»`);
  });
});

describe("sypi-statusline session-entry contracts", () => {
  it("parses git diff --shortstat", () => {
    expect(parseShortstat(" 3 files changed, 42 insertions(+), 10 deletions(-)\n")).toEqual({
      files: 3,
      insertions: 42,
      deletions: 10,
    });
    expect(parseShortstat(" 1 file changed, 2 deletions(-)")).toEqual({
      files: 1,
      insertions: 0,
      deletions: 2,
    });
    expect(parseShortstat("")).toBeUndefined();
  });

  it("reads the latest /fuckit bypass state", () => {
    expect(
      readFuckit([{ type: "custom", customType: "sypi.fuckit", data: { bypass: true } }]),
    ).toBe(true);
    expect(
      readFuckit([
        { type: "custom", customType: "sypi.fuckit", data: { bypass: true } },
        { type: "custom", customType: "sypi.fuckit", data: { bypass: false } },
      ]),
    ).toBe(false);
    expect(readFuckit([])).toBe(false);
  });

  it("reads the ultracode on flag", () => {
    expect(
      readUltracode([{ type: "custom", customType: "sypi.ultracode", data: { on: true } }]),
    ).toBe(true);
    expect(readUltracode([])).toBe(false);
  });

  it("reads the active agent name, latest entry wins, absent = undefined", () => {
    expect(
      readActiveAgent([
        { type: "custom", customType: "sypi.subagents.active", data: { name: "reviewer" } },
        { type: "custom", customType: "sypi.subagents.active", data: { name: "planner" } },
      ]),
    ).toBe("planner");
    expect(readActiveAgent([])).toBeUndefined();
    expect(
      readActiveAgent([
        { type: "custom", customType: "sypi.subagents.active", data: { name: "" } },
      ]),
    ).toBeUndefined();
  });

  it("reads subagent tok/s (per-second, from the 10s window), omitting zero/stale/completion", () => {
    // tokensLast10s counts a 10s window → displayed rate is value / 10.
    expect(
      readSubagentTps(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 1, tokensLast10s: 4560, at: 1_000 },
          },
        ],
        1_000,
      ),
    ).toBe(456);
    expect(
      readSubagentTps(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 0, tokensLast10s: 0, at: 1_000 },
          },
        ],
        1_000,
      ),
    ).toBeUndefined();
    // a heartbeat older than the stale threshold is dropped (agents no longer live)
    expect(
      readSubagentTps(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 1, tokensLast10s: 4560, at: 1_000 },
          },
        ],
        1_000 + 31_000,
      ),
    ).toBeUndefined();
    // final completion entry carries no live rate
    expect(
      readSubagentTps(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { agent: "x", model: "m", input: 1, output: 2 },
          },
        ],
        1_000,
      ),
    ).toBeUndefined();
  });

  it("reads the live subagent count, dropping stale heartbeats", () => {
    expect(
      readSubagentActive(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 2, tokensLast10s: 10, at: 1_000 },
          },
        ],
        1_000,
      ),
    ).toBe(2);
    expect(
      readSubagentActive(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 0, tokensLast10s: 0, at: 1_000 },
          },
        ],
        1_000,
      ),
    ).toBeUndefined();
    // stale: the same live heartbeat, read 31s later → no longer counted
    expect(
      readSubagentActive(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 2, tokensLast10s: 10, at: 1_000 },
          },
        ],
        1_000 + 31_000,
      ),
    ).toBeUndefined();
    // absent `at` is unknown, not stale — still counted (defensive)
    expect(
      readSubagentActive(
        [
          {
            type: "custom",
            customType: "sypi.subagents.usage",
            data: { active: 3, tokensLast10s: 10 },
          },
        ],
        9_999_999,
      ),
    ).toBe(3);
    expect(readSubagentActive([], 1_000)).toBeUndefined();
  });

  it("restores effort from the latest thinking_level_change entry", () => {
    expect(readThinkingLevel([{ type: "thinking_level_change", thinkingLevel: "high" }])).toBe(
      "high",
    );
    expect(
      readThinkingLevel([
        { type: "thinking_level_change", thinkingLevel: "high" },
        { type: "thinking_level_change", thinkingLevel: "low" },
      ]),
    ).toBe("low");
    expect(readThinkingLevel([])).toBeUndefined();
  });
});

describe("maple theme asset", () => {
  const schemaPath = fileURLToPath(
    new URL(
      "../../packages/coding-agent/src/modes/interactive/theme/theme-schema.json",
      import.meta.url,
    ),
  );
  const schema = JSON.parse(readFileSync(schemaPath, "utf8")) as {
    properties: { colors: { required: string[]; properties: Record<string, unknown> } };
  };
  const maple = JSON.parse(
    readFileSync(fileURLToPath(new URL("./maple.json", import.meta.url)), "utf8"),
  ) as {
    name: string;
    vars: Record<string, string | number>;
    colors: Record<string, string | number>;
    export?: Record<string, string | number>;
  };

  function isColorValue(value: unknown): boolean {
    if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value <= 255;
    if (typeof value !== "string") return false;
    if (value === "" || /^#[0-9a-fA-F]{6}$/.test(value)) return true;
    return Object.hasOwn(maple.vars, value); // variable reference
  }

  it("is named maple and defines every color the schema requires", () => {
    expect(maple.name).toBe("maple");
    expect(maple.name).not.toContain("/");
    for (const key of schema.properties.colors.required) {
      expect(maple.colors, `missing required color "${key}"`).toHaveProperty(key);
    }
  });

  it("only uses color keys the schema knows (additionalProperties: false)", () => {
    const known = new Set(Object.keys(schema.properties.colors.properties));
    for (const key of Object.keys(maple.colors)) {
      expect(known.has(key), `unknown color key "${key}"`).toBe(true);
    }
  });

  it("uses valid color values throughout (hex, palette index, or resolvable var)", () => {
    for (const [key, value] of Object.entries(maple.vars)) {
      expect(
        typeof value === "number" || value === "" || /^#[0-9a-fA-F]{6}$/.test(String(value)),
        `var "${key}" must be hex or palette index`,
      ).toBe(true);
    }
    for (const [key, value] of Object.entries(maple.colors)) {
      expect(isColorValue(value), `color "${key}" = ${String(value)} invalid`).toBe(true);
    }
    for (const [key, value] of Object.entries(maple.export ?? {})) {
      expect(isColorValue(value), `export "${key}" = ${String(value)} invalid`).toBe(true);
    }
  });
});

describe("startup logo", () => {
  // Real ANSI, not `«token:text»` markers: the logo makes width decisions on
  // its own styled output, and marker text would count toward that width.
  const CODES: Record<string, number> = { text: 31, accent: 32, muted: 33, dim: 34 };
  const paintToken = (color: string, t: string): string => `[${CODES[color] ?? 39}m${t}`;
  const theme = { fg: paintToken } as unknown as Theme;
  const sypiPackage: unknown = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
  );
  const sypiVersion =
    typeof sypiPackage === "object" &&
    sypiPackage !== null &&
    typeof (sypiPackage as { version?: unknown }).version === "string"
      ? (sypiPackage as { version: string }).version
      : "0.0.0";

  it("renders the two-tone SYPI wordmark at full width", () => {
    const lines = renderLogo(theme, 80);
    const art = lines.filter((l) => l.includes("█"));
    expect(art).toHaveLength(5);
    // JARDO painted in the foreground token, PI in the accent token
    expect(art[0]).toContain(paintToken("text", ""));
    expect(art[0]).toContain(paintToken("accent", ""));
    // subtitle present
    expect(lines.join("\n")).toContain(paintToken("muted", "personal pi coding-agent"));
    // sypi's own version alongside the host Pi version
    expect(lines.join("\n")).toContain(`sypi v${sypiVersion}`);
    expect(lines.join("\n")).toContain("pi v");
  });

  it("falls back to a compact mark on narrow terminals", () => {
    const lines = renderLogo(theme, 20);
    expect(lines.some((l) => l.includes("█"))).toBe(false);
    expect(lines.join("")).toContain(paintToken("text", "Jardo"));
    expect(lines.join("")).toContain(paintToken("accent", "Pi"));
    expect(lines.join("")).toContain(`sypi v${sypiVersion}`);
  });

  it("keeps every line within the terminal width on a phone-narrow terminal", () => {
    const summary = { extensions: 69, skills: 0, profile: "work", model: "Claude Opus 4.8" };
    for (const width of [20, 30, 49, 56, 80]) {
      const lines = renderLogo(theme, width, { rows: 40, summary });
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("sheds the tagline, then summary segments right-to-left, as width shrinks", () => {
    const summary = { extensions: 69, skills: 0, profile: "work", model: "Claude Opus 4.8" };
    const narrow = renderLogo(theme, 49, { rows: 40, summary }).join("\n");
    expect(narrow).not.toContain("personal pi coding-agent");
    expect(narrow).toContain(`sypi v${sypiVersion}`);
    expect(narrow).toContain(`${paintToken("accent", "69")} ${paintToken("muted", "extensions")}`);
    expect(narrow).toContain(`${paintToken("muted", "profile ")}${paintToken("text", "work")}`);
    expect(narrow).not.toContain(paintToken("muted", "model "));
  });

  it("appends a what's-loaded summary from sypi's own sources", () => {
    const lines = renderLogo(theme, 80, {
      summary: { extensions: 66, skills: 12, profile: "maple", model: "claude-opus-4-8" },
    });
    const joined = lines.join("\n");
    expect(joined).toContain(`${paintToken("accent", "66")} ${paintToken("muted", "extensions")}`);
    expect(joined).toContain(`${paintToken("accent", "12")} ${paintToken("muted", "skills")}`);
    expect(joined).toContain(`${paintToken("muted", "profile ")}${paintToken("text", "maple")}`);
    expect(joined).toContain(
      `${paintToken("muted", "model ")}${paintToken("text", "claude-opus-4-8")}`,
    );
  });

  it("emits the logo at natural height, never padded to fill the viewport", () => {
    const lines = renderLogo(theme, 80, { rows: 40 });
    // NOT padded to rows-reserve (37) — a viewport-tall header would scroll the
    // logo off the top on load. Natural full-wordmark height only.
    expect(lines.length).toBeLessThan(15);
    // last line is a single trailing separator blank, not a pad block
    expect(lines.at(-1)).toBe("");
    expect(lines.at(-2)).not.toBe("");
    // the logo art is present at the top
    expect(lines.filter((l) => l.includes("█"))).toHaveLength(5);
  });

  it("renders the same natural height whether or not rows is known", () => {
    const withoutRows = renderLogo(theme, 80);
    const withAmpleRows = renderLogo(theme, 80, { rows: 40 });
    // rows never pads — a tall terminal gets the same block as an unknown one.
    expect(withAmpleRows).toHaveLength(withoutRows.length);
  });

  describe("height matrix (logo must stay visible, never padded off-screen)", () => {
    const summary = { extensions: 66, skills: 12, profile: "maple", model: "claude-opus-4-8" };

    // the footer/prompt reserve (START_PAGE_RESERVE_ROWS) — total printed
    // height (header + this) must never exceed `rows`, or the header scrolls
    // above the fold before the footer/prompt are even drawn.
    const RESERVE = 3;

    for (const rows of [20, 30, 50]) {
      it(`fits the full wordmark within the viewport at rows=${rows}`, () => {
        const lines = renderLogo(theme, 80, { rows, summary });
        // total header height must never exceed the viewport reserved for it
        expect(lines.length).toBeLessThanOrEqual(rows - RESERVE);
        // the wordmark art survives (full form chosen, not the compact fallback)
        const artIndex = lines.findIndex((l) => l.includes("█"));
        expect(artIndex).toBeGreaterThanOrEqual(0);
        // the logo sits at the top of the filled region, well within the
        // visible rows — not pushed down/off by leading padding.
        expect(artIndex).toBeLessThan(rows - RESERVE);
      });
    }

    it("falls back to the compact mark on a very short terminal (rows=10)", () => {
      const lines = renderLogo(theme, 80, { rows: 10, summary });
      // the block-pixel wordmark never renders — it alone would already
      // overflow a 10-row terminal once the footer/prompt reserve is added.
      expect(lines.some((l) => l.includes("█"))).toBe(false);
      // the compact single-line mark is present instead, at the very top
      expect(lines[0]).toBe("");
      expect(lines[1]).toContain(paintToken("text", "Jardo"));
      expect(lines[1]).toContain(paintToken("accent", "Pi"));
      // total printed height (header + reserve) must still fit the terminal
      expect(lines.length + RESERVE).toBeLessThanOrEqual(10);
    });
  });
});

// ── integration: session_start wires footer + theme, live refresh + cleanup ──

type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
type FooterTheme = Parameters<FooterFactory>[1];
type Handler = (event: unknown, ctx: unknown) => unknown;

interface World {
  home: string;
  pi: unknown;
  ctx: ExtensionContext;
  emit: (event: string, payload: unknown) => Promise<void>;
  footer: () => ReturnType<FooterFactory> | undefined;
  header: () => { render: (width: number) => string[] } | undefined;
  themesSet: string[];
  notifications: Array<{ message: string; level: string | undefined }>;
  renders: () => number;
  setThemeSuccess: boolean;
  uiThemeName: string;
  /** Extension statuses surfaced through the fake FooterDataProvider. */
  statuses: Map<string, string>;
  /** setWorkingMessage calls (undefined = restore default). */
  working: Array<string | undefined>;
  /** setWorkingIndicator calls (undefined = restore default spinner). */
  indicators: Array<{ frames?: string[]; intervalMs?: number } | undefined>;
  /** The fake session entries (tests may push contract entries). */
  entries: unknown[];
  /** How many times getEntries() has been called (scan-coalescing guard). */
  entriesReads: () => number;
}

function makeWorld(options?: { uiThemeName?: string; setThemeSuccess?: boolean }): World {
  const home = mkdtempSync(join(tmpdir(), "sypi-statusline-"));
  process.env["PI_CODING_AGENT_DIR"] = home;

  const handlers = new Map<string, Handler[]>();
  const themesSet: string[] = [];
  const notifications: Array<{ message: string; level: string | undefined }> = [];
  const statuses = new Map<string, string>();
  const working: Array<string | undefined> = [];
  const indicators: Array<{ frames?: string[]; intervalMs?: number } | undefined> = [];
  let footerComponent: ReturnType<FooterFactory> | undefined;
  let headerComponent: { render: (width: number) => string[] } | undefined;
  let renderCount = 0;
  let getEntriesCalls = 0;

  const world: World = {
    home,
    themesSet,
    notifications,
    statuses,
    working,
    indicators,
    entries: [],
    footer: () => footerComponent,
    header: () => headerComponent,
    renders: () => renderCount,
    entriesReads: () => getEntriesCalls,
    setThemeSuccess: options?.setThemeSuccess ?? true,
    uiThemeName: options?.uiThemeName ?? "dark",
    pi: undefined,
    ctx: undefined as unknown as ExtensionContext,
    emit: async (event, payload) => {
      for (const handler of handlers.get(event) ?? []) {
        await handler(payload, world.ctx);
      }
    },
  };

  const fakeTui = {
    requestRender: (): void => {
      renderCount += 1;
    },
  };
  const fakeTheme = {
    name: world.uiThemeName,
    fg: (color: string, t: string): string => `«${color}:${t}»`,
  };

  world.pi = {
    on: (event: string, handler: Handler): void => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    exec: (): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> =>
      Promise.resolve({ stdout: "", stderr: "", code: 1, killed: false }),
  };

  const entries: unknown[] = [
    {
      type: "message",
      message: { role: "assistant", usage: { input: 1200, output: 800, cost: { total: 0.42 } } },
    },
    { type: "custom", customType: "sypi.goal", data: { goal: { text: "ship v1" } } },
  ];
  world.entries = entries;

  world.ctx = {
    cwd: home,
    hasUI: true,
    mode: "tui",
    model: { name: "Claude Test" },
    sessionManager: {
      getEntries: () => {
        getEntriesCalls += 1;
        return entries;
      },
      getHeader: () => ({
        type: "session",
        id: "s",
        timestamp: new Date(NOW).toISOString(),
        cwd: home,
      }),
    },
    modelRegistry: {
      find: () => undefined,
      isUsingOAuth: () => false,
    },
    getContextUsage: () => ({ tokens: 3700, contextWindow: 10_000, percent: 37 }),
    ui: {
      theme: fakeTheme,
      setHeader: (
        factory:
          | ((tui: unknown, theme: unknown) => { render: (width: number) => string[] })
          | undefined,
      ): void => {
        headerComponent = factory === undefined ? undefined : factory(fakeTui, fakeTheme);
      },
      setTheme: (theme: string): { success: boolean; error?: string } => {
        themesSet.push(theme);
        return world.setThemeSuccess ? { success: true } : { success: false, error: "not found" };
      },
      setFooter: (factory: FooterFactory | undefined): void => {
        const fakeFooterData = {
          getGitBranch: (): string | null => null,
          getExtensionStatuses: (): ReadonlyMap<string, string> => statuses,
          getAvailableProviderCount: (): number => 0,
          onBranchChange: (): (() => void) => () => {},
        };
        footerComponent =
          factory === undefined
            ? undefined
            : factory(
                fakeTui as unknown as Parameters<FooterFactory>[0],
                fakeTheme as unknown as FooterTheme,
                fakeFooterData as unknown as Parameters<FooterFactory>[2],
              );
      },
      setStatus: (key: string, value: string | undefined): void => {
        if (value === undefined) statuses.delete(key);
        else statuses.set(key, value);
      },
      setWorkingMessage: (message?: string): void => {
        working.push(message);
      },
      setWorkingIndicator: (indicator?: { frames?: string[]; intervalMs?: number }): void => {
        indicators.push(indicator);
      },
      notify: (message: string, level?: string): void => {
        notifications.push({ message, level });
      },
    },
  } as unknown as ExtensionContext;

  return world;
}

/** Write a profile whose `statusline` block carries the enhancement toggles and make it active. */
function activateStatuslineProfile(block: Record<string, unknown>): void {
  writeFileSync(profilePath("nite"), `${JSON.stringify({ statusline: block }, null, 2)}\n`);
  writeState({ activeProfile: "nite" });
}

describe("sypi-statusline extension wiring", () => {
  beforeEach(() => {
    clearDiffCache();
    clearGitStatusCache();
    clearThemeAssetCache();
    resetOpenBoards();
    resetExtConfigWarnings();
    // Theme choice reads COLORTERM. Inheriting it makes the suite pass on a
    // truecolor desktop and fail anywhere it is unset, CI included.
    vi.stubEnv("COLORTERM", "truecolor");
    // "Date" is faked so advanceTimersByTime is the injected-clock seam for the
    // windowed tok/s tracker — tests drive time, never sleep.
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("installs maple into Pi's custom-themes dir and applies it on session_start", async () => {
    const world = makeWorld();
    await world.emit("noop", {}); // no handlers yet — sanity that emit is safe
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const installed = join(world.home, "themes", "maple.json");
    expect(existsSync(installed)).toBe(true);
    const asset = readFileSync(fileURLToPath(new URL("./maple.json", import.meta.url)), "utf8");
    expect(readFileSync(installed, "utf8")).toBe(asset);
    expect(world.themesSet).toEqual(["maple"]);
    expect(world.notifications).toEqual([]);
  });

  it("replaces Pi's footer with a themed HUD that renders below the chat", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const footer = world.footer();
    expect(footer).toBeDefined();
    // Wide render: markerStyle renders colours as visible «…» text, inflating
    // measured width past the footer's width clamp. Real ANSI is zero-width, so
    // this only bites the test double; width behaviour is covered separately.
    const lines = footer?.render(400) ?? [];
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines[0]).toContain("«accent:Claude Test»");
    expect(lines[0]).toContain("ctx 37%");
    expect(lines[1]).toContain("↑1.2k ↓800");
    expect(lines[1]).toContain("$0.42");
    expect(lines[1]).toContain("«borderAccent: ship v1»");

    // turn_end re-collects state and requests a re-render
    const before = world.renders();
    await world.emit("turn_end", { type: "turn_end" });
    expect(world.renders()).toBeGreaterThan(before);
  });

  it("surfaces the subagents pill from footer data as a line-1 segment", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const before = world.footer()?.render(400) ?? [];
    expect(before[0]).not.toContain("2 agents");
    world.statuses.set("subagents", `${ICONS.agent} 2 agents`);
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[0]).toContain(`${ICONS.agent} 2 agents»`);
  });

  it("installs an amber-pulse working indicator with theme-token frames", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    expect(world.indicators).toHaveLength(1);
    const frames = world.indicators[0]?.frames ?? [];
    expect(frames).toHaveLength(WORKING_FRAME_TOKENS.length);
    // every frame is the pulse glyph painted through a theme token (fake fg marker)
    frames.forEach((frame, i) => {
      expect(frame).toBe(`«${WORKING_FRAME_TOKENS[i]}:${ICONS.working}»`);
    });
    expect(world.indicators[0]?.intervalMs).toBeGreaterThan(0);
  });

  it("streams a live working message per tool, ticks elapsed, resets on turn end", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read",
      args: { path: "/repo/manager.ts" },
    });
    expect(world.working.at(-1)).toBe("Reading manager.ts · 0s");

    // the 1s tick advances the elapsed suffix without new events
    vi.advanceTimersByTime(2_000);
    expect(world.working.at(-1)).toBe("Reading manager.ts · 2s");

    // tool done, no live subagents → restore Pi's default message
    await world.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "t1",
      toolName: "read",
      result: {},
      isError: false,
    });
    expect(world.working.at(-1)).toBeUndefined();

    // between tools with live subagents → "N agents live" (heartbeat stamped now)
    world.entries.push({
      type: "custom",
      customType: "sypi.subagents.usage",
      data: { active: 2, tokensLast10s: 100, at: Date.now() },
    });
    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t2",
      toolName: "bash",
      args: { cmd: "npm test" },
    });
    // command value is redacted from the footer — verb only, never the raw command
    expect(world.working.at(-1)).toMatch(/^Running · \d+s$/u);
    await world.emit("tool_execution_end", {
      type: "tool_execution_end",
      toolCallId: "t2",
      toolName: "bash",
      result: {},
      isError: false,
    });
    expect(world.working.at(-1)).toMatch(/^2 agents live · \d+s$/u);

    // turn end resets the indicator to Pi's default
    await world.emit("turn_end", { type: "turn_end" });
    expect(world.working.at(-1)).toBeUndefined();
  });

  it("installs the SyPi wordmark as the startup header", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const header = world.header();
    expect(header).toBeDefined();
    const art = (header?.render(120) ?? []).filter((l) => l.includes("█"));
    expect(art).toHaveLength(5);
    expect(art[0]).toContain("«accent:");
  });

  it("polls on a 1s interval and clears the timer on shutdown", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    const before = world.renders();
    vi.advanceTimersByTime(1000);
    expect(world.renders()).toBeGreaterThan(before);

    await world.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows the windowed burst rate on message_update, not the turn average", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const update = (output: number): Promise<void> =>
      world.emit("message_update", {
        type: "message_update",
        message: { role: "assistant", usage: { output } },
      });

    // turn begins with a trickle, then a long tool wait (idle gap)
    const before = world.renders();
    await update(10);
    expect(world.renders()).toBeGreaterThan(before);
    vi.advanceTimersByTime(20_000);
    // burst: 2000 tokens in 500ms — the rate must reflect the burst window,
    // not output ÷ whole-turn wall clock (which would read ~100 tok/s here)
    await update(100);
    vi.advanceTimersByTime(500);
    await update(2100);
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[0]).toContain("4000 tok/s"); // 2000 tokens / 0.5s

    // streaming stops: each 1s tick re-derives the rate against NOW, so the
    // displayed value DECAYS instead of freezing at 4000; once the sample
    // window empties, the last decayed rate is held (TPS_HOLD_MS) — it never
    // snaps back up or vanishes on the spot.
    vi.advanceTimersByTime(14_500); // tracker idle; hold replays the decayed rate
    const held = world.footer()?.render(400) ?? [];
    expect(held[0]).not.toContain("4000 tok/s"); // frozen-rate regression guard
    expect(held[0]).toContain("200 tok/s"); // 2000 tokens over the full 10s window

    // once the hold window (TPS_HOLD_MS past the last live sample) lapses, drop it.
    vi.advanceTimersByTime(10_000);
    const idle = world.footer()?.render(400) ?? [];
    expect(idle[0]).not.toContain("tok/s");
  });

  it("shows a separator rule while a Convention-A board is open (core seam)", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const before = world.footer()?.render(400) ?? [];
    expect(before[0]).not.toContain("─");

    // any extension mounting a board through the core chrome flips the signal
    const board = boardWithSeparator({
      render: (): string[] => ["list"],
      invalidate: (): void => {},
    }) as { dispose?: () => void };
    const during = world.footer()?.render(400) ?? [];
    expect(during[0]).toContain("«dim:───");
    expect(during[1]).toContain("«accent:Claude Test»");

    // the host disposing the board (close) drops the rule again
    board.dispose?.();
    const after = world.footer()?.render(400) ?? [];
    expect(after[0]).not.toContain("─");
  });

  it("the 1s tick re-derives subagent tok/s — no message_update needed", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect((world.footer()?.render(400) ?? [])[0]).not.toContain("tok/s");

    // a subagent heartbeat lands between message_update events…
    world.entries.push({
      type: "custom",
      customType: "sypi.subagents.usage",
      data: { active: 2, tokensLast10s: 500, at: Date.now() },
    });
    // …and the next tick alone surfaces it (500 tokens / 10s window = +50)
    vi.advanceTimersByTime(1_000);
    expect((world.footer()?.render(400) ?? [])[0]).toContain("(+50)");

    // once the heartbeat goes stale the tick drops the suffix again
    vi.advanceTimersByTime(31_000);
    expect((world.footer()?.render(400) ?? [])[0]).not.toContain("(+");
  });

  it("applies the active profile's theme instead of maple when set", async () => {
    const world = makeWorld();
    writeProfile({ name: "work", theme: "solarized" });
    writeState({ activeProfile: "work" });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(world.themesSet).toEqual(["solarized"]);
  });

  it("skips setTheme when the desired theme is already active", async () => {
    const world = makeWorld({ uiThemeName: "maple" });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(world.themesSet).toEqual([]);
  });

  it("warns when the desired theme cannot be applied", async () => {
    const world = makeWorld({ setThemeSuccess: false });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(world.notifications).toHaveLength(1);
    expect(world.notifications[0]?.level).toBe("warning");
    expect(world.notifications[0]?.message).toContain('"maple"');
  });

  it("does nothing outside the TUI (print/rpc modes)", async () => {
    const world = makeWorld();
    (world.ctx as { mode: string }).mode = "print";
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(existsSync(join(world.home, "themes", "maple.json"))).toBe(false);
    expect(world.footer()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("installMapleTheme is idempotent", () => {
    const world = makeWorld();
    const dir = join(world.home, "themes");
    const first = installMapleTheme(dir);
    const stampBefore = readFileSync(first, "utf8");
    const second = installMapleTheme(dir);
    expect(second).toBe(first);
    expect(readFileSync(second, "utf8")).toBe(stampBefore);
  });

  // ── editable maple theme copy ─────────────────────────────────────

  it("session_start seeds a user-editable sypi/themes/maple.json AND the Pi-native mirror", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const asset = readFileSync(fileURLToPath(new URL("./maple.json", import.meta.url)), "utf8");
    const seeded = join(world.home, "sypi", "themes", "maple.json");
    const installed = join(world.home, "themes", "maple.json");
    expect(readFileSync(seeded, "utf8")).toBe(asset);
    expect(readFileSync(installed, "utf8")).toBe(asset);
  });

  it("seeds and mirrors the palette-index twin alongside maple", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const asset = readFileSync(fileURLToPath(new URL("./maple-256.json", import.meta.url)), "utf8");
    expect(readFileSync(join(world.home, "sypi", "themes", "maple-256.json"), "utf8")).toBe(asset);
    expect(readFileSync(join(world.home, "themes", "maple-256.json"), "utf8")).toBe(asset);
  });

  it("picks the theme from COLORTERM, since SSH drops it and 24-bit output would be mangled", () => {
    expect(supportsTrueColor({ COLORTERM: "truecolor" })).toBe(true);
    expect(supportsTrueColor({ COLORTERM: "24bit" })).toBe(true);
    expect(supportsTrueColor({})).toBe(false);
    expect(autoThemeName({ COLORTERM: "TrueColor" })).toBe("maple");
    // an SSH session on a kitty-claiming client: TERM alone proves nothing
    expect(autoThemeName({ TERM: "xterm-kitty" })).toBe("maple-256");
  });

  it("maple-256 mirrors maple's roles using palette indices, never hex", () => {
    const hex: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL("./maple.json", import.meta.url)), "utf8"),
    );
    const palette: unknown = JSON.parse(
      readFileSync(fileURLToPath(new URL("./maple-256.json", import.meta.url)), "utf8"),
    );
    expect(Object.keys(vars(palette))).toEqual(Object.keys(vars(hex)));
    expect(colors(palette)).toEqual(colors(hex));
    for (const [name, value] of Object.entries(vars(palette))) {
      expect(typeof value, name).toBe("number");
      // 0-15 are redefined by the client's own color scheme; 16+ is the fixed cube
      expect(value as number, name).toBeGreaterThanOrEqual(16);
      expect(value as number, name).toBeLessThanOrEqual(255);
    }
  });

  it("a user edit to sypi/themes/maple.json survives session_start and propagates to the mirror", async () => {
    const world = makeWorld();
    const seededPath = seedMapleTheme();
    const edited = `${JSON.stringify({ name: "maple", vars: {}, colors: {} }, null, 2)}\n`;
    writeFileSync(seededPath, edited);

    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    expect(readFileSync(seededPath, "utf8")).toBe(edited); // write-if-absent: untouched
    const installed = join(world.home, "themes", "maple.json");
    expect(readFileSync(installed, "utf8")).toBe(edited); // copy-out tracks the edit
  });

  it("a direct edit to the Pi-native maple.json is overwritten back from sypi/themes", async () => {
    const world = makeWorld();
    seedMapleTheme();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const installed = join(world.home, "themes", "maple.json");
    const asset = readFileSync(installed, "utf8");
    writeFileSync(installed, "not the real theme");

    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(readFileSync(installed, "utf8")).toBe(asset); // derived mirror, not authoritative
  });

  it("seedMapleTheme is write-if-absent and returns the same path on repeat calls", () => {
    makeWorld();
    const first = seedMapleTheme();
    const asset = readFileSync(first, "utf8");
    writeFileSync(first, "hand-edited");
    const second = seedMapleTheme();
    expect(second).toBe(first);
    expect(readFileSync(second, "utf8")).toBe("hand-edited"); // never clobbered
    expect(asset).not.toBe("hand-edited");
  });

  it("caches the seeded theme by mtime and skips the re-read when fresh", () => {
    const world = makeWorld();
    const dir = join(world.home, "themes");
    const src = seedMapleTheme();
    const original = readFileSync(src, "utf8");
    installMapleTheme(dir); // caches source by mtime, writes the mirror
    const target = join(dir, "maple.json");
    expect(readFileSync(target, "utf8")).toBe(original);

    // corrupt the source content but RESTORE its exact mtime → looks unchanged
    const mtime = statSync(src).mtime;
    writeFileSync(src, "STALE-EDIT");
    utimesSync(src, mtime, mtime);
    installMapleTheme(dir);
    // the source read was skipped (mtime fresh) → the stale bytes never reach
    // the mirror, which still holds the ORIGINAL — proof the copy short-circuited
    expect(readFileSync(target, "utf8")).toBe(original);

    // a genuine edit with a clearly-later mtime busts the cache and propagates
    // (set the mtime explicitly — the whole test runs sub-millisecond, so a bare
    // write could collide on the same integer-ms stamp)
    const later = new Date(mtime.getTime() + 10_000);
    writeFileSync(src, "FRESH-EDIT");
    utimesSync(src, later, later);
    installMapleTheme(dir);
    expect(readFileSync(target, "utf8")).toBe("FRESH-EDIT");
  });

  // ── git-status cache + deferred first paint ────────────────

  it("caches git status across refreshes within the TTL — no repeat spawns", async () => {
    const world = makeWorld();
    let revParse = 0;
    (world.pi as { exec: unknown }).exec = (
      _cmd: string,
      args: string[],
    ): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> => {
      if (args.includes("rev-parse")) revParse += 1;
      return Promise.resolve({
        stdout: args.includes("rev-parse") ? "main" : "0",
        stderr: "",
        code: 0,
        killed: false,
      });
    };
    statusline(world.pi as Parameters<typeof statusline>[0]);
    // session_start's cheap paint defers git; turn_end flushes the first real
    // refresh (populating the status cache at the faked `now`).
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    await world.emit("turn_end", { type: "turn_end" });
    const afterFirst = revParse;
    expect(afterFirst).toBeGreaterThan(0);

    // a second refresh at the SAME clock reuses the cache — zero new git spawns
    await world.emit("turn_end", { type: "turn_end" });
    expect(revParse).toBe(afterFirst);
  });

  it("defers git off the first paint, then fills it on the deferred refresh", async () => {
    const world = makeWorld();
    (world.pi as { exec: unknown }).exec = (
      _cmd: string,
      args: string[],
    ): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> =>
      Promise.resolve({
        stdout: args.includes("rev-parse") ? "featurex" : "0",
        stderr: "",
        code: 0,
        killed: false,
      });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    // synchronous first paint: cheap fields present, git branch NOT yet resolved
    const first = world.footer()?.render(400) ?? [];
    expect(first[0]).toContain("«accent:Claude Test»");
    expect(first.join("")).not.toContain("featurex");

    // the deferred refresh completes (flushed by the next awaited event) → branch fills in
    await world.emit("turn_end", { type: "turn_end" });
    expect((world.footer()?.render(400) ?? []).join("")).toContain("featurex");
  });

  it("the 1s tick makes a SINGLE entries scan (subagent tok/s + count coalesced)", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    // settle the deferred first refresh so its scans don't bleed into the count
    await world.emit("turn_end", { type: "turn_end" });

    const before = world.entriesReads();
    vi.advanceTimersByTime(1_000); // exactly one tick
    // one scan for the heartbeat, reused for both tok/s and the working message
    expect(world.entriesReads() - before).toBe(1);
  });

  // ── enhancement pack wiring ─────────────────────────────────────────

  it("shows last-turn latency when the profile enables it", async () => {
    const world = makeWorld();
    activateStatuslineProfile({ latency: true });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    // no latency segment before the first turn completes
    expect((world.footer()?.render(400) ?? [])[1]).not.toContain(ICONS.latency);

    await world.emit("turn_start", { type: "turn_start" });
    vi.advanceTimersByTime(3200);
    await world.emit("turn_end", { type: "turn_end" });
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[1]).toContain(`${ICONS.latency} 3.2s`);
  });

  it("follows the file:line the agent is touching when enabled", async () => {
    const world = makeWorld();
    activateStatuslineProfile({ follow: true });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read",
      args: { path: "/repo/src/manager.ts", offset: 42 },
    });
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[0]).toContain(`${ICONS.follow} manager.ts:42`);
  });

  it("tracks egress hosts and flags a first-seen one, no enforcement", async () => {
    const world = makeWorld();
    activateStatuslineProfile({ egress: true });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const touch = (command: string): Promise<void> =>
      world.emit("tool_execution_start", {
        type: "tool_execution_start",
        toolCallId: "e",
        toolName: "bash",
        args: { command },
      });

    await touch("curl https://api.github.com/repos");
    let line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 1`);
    expect(line).toContain("!api.github.com"); // first-seen flagged

    // touching the SAME host again keeps the count and clears the first-seen flag
    await touch("curl https://api.github.com/issues");
    line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 1`);
    expect(line).not.toContain("!api.github.com");

    // a brand-new host bumps the count and re-flags
    await touch("curl https://example.com/data");
    line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 2`);
    expect(line).toContain("!example.com");
  });

  it("a multi-host call flags the FIRST newly-seen host, not the last iterated", async () => {
    const world = makeWorld();
    activateStatuslineProfile({ egress: true });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const touch = (command: string): Promise<void> =>
      world.emit("tool_execution_start", {
        type: "tool_execution_start",
        toolCallId: "e",
        toolName: "bash",
        args: { command },
      });

    // seed one host so it is already in the ledger
    await touch("curl https://seen.example.com");
    let line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 1`);
    expect(line).toContain("!seen.example.com");

    // one call touching a NEW host first, then the ALREADY-SEEN host last: the
    // flag must name the new host, not whichever host the loop iterated last
    // (the old bug flagged the last host, which here is already seen → no flag).
    await touch("git clone https://alpha.example.com/x && curl https://seen.example.com/y");
    line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 2`);
    expect(line).toContain("!alpha.example.com"); // FIRST newly-seen host flagged
    expect(line).not.toContain("!seen.example.com"); // not the last-iterated host

    // when several hosts are new in one call, the FIRST one wins the flag
    await touch("git clone https://beta.example.com/x && curl https://gamma.example.com/y");
    line = (world.footer()?.render(400) ?? [])[1] ?? "";
    expect(line).toContain(`${ICONS.egress} 4`);
    expect(line).toContain("!beta.example.com");
    expect(line).not.toContain("!gamma.example.com");
  });

  it("renders the context cell as a fill meter when enabled", async () => {
    const world = makeWorld();
    activateStatuslineProfile({ contextMeter: true });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    // makeWorld's getContextUsage stub reports 37% → bar + pct
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[0]).toContain(`ctx ${bar(37)} 37%`);
  });

  it("a mistyped statusline key never zeroes the block or the profile (theme survives)", async () => {
    const world = makeWorld();
    // `latency: "yes"` is a typo; `follow: true` is valid; theme rides the same profile
    writeFileSync(
      profilePath("nite"),
      `${JSON.stringify({ theme: "solarized", statusline: { latency: "yes", follow: true } }, null, 2)}\n`,
    );
    writeState({ activeProfile: "nite" });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    // the profile itself survives the typo — its theme is still applied
    expect(world.themesSet).toEqual(["solarized"]);
    // the mistyped key is surfaced once, by name, as a warning
    const warning = world.notifications.find((n) => n.message.includes("statusline.latency"));
    expect(warning?.level).toBe("warning");
    // the valid sibling key still works: follow renders on the next tool event
    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read",
      args: { path: "/repo/src/manager.ts", offset: 42 },
    });
    expect((world.footer()?.render(400) ?? [])[0]).toContain(`${ICONS.follow} manager.ts:42`);
  });

  it("shows no enhancement-pack segments under the default (unconfigured) profile", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    await world.emit("turn_start", { type: "turn_start" });
    vi.advanceTimersByTime(2000);
    await world.emit("turn_end", { type: "turn_end" });
    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
      args: { command: "curl https://api.github.com/x", path: "/repo/manager.ts" },
    });

    const lines = world.footer()?.render(400) ?? [];
    expect(lines[0]).not.toContain(ICONS.follow);
    expect(lines[0]).not.toContain(ICONS.gauge);
    expect(lines[1]).not.toContain(ICONS.latency);
    expect(lines[1]).not.toContain(ICONS.egress);
    // and the context cell stays bare (no meter bar)
    expect(lines[0]).toContain("ctx 37%");
    expect(lines[0]).not.toContain(`ctx ${bar(37)}`);
  });
});

// ── TPS + TTFT tempo ledger ──────────────────────────────────────────

/** Feed a synthetic update stream: one sample per (gapMs, cumulativeOutput). */
function feed(
  ledger: TempoLedger,
  updates: Array<{ gap: number; output: number }>,
  start = 1000,
): void {
  ledger.turnStart(start);
  ledger.messageStart(start);
  let t = start;
  for (const u of updates) {
    t += u.gap;
    ledger.messageUpdate(u.output, t);
  }
}

const noCap = (): undefined => undefined;

describe("tempo ledger", () => {
  it("primary branch: ≥5 stall-free updates yield pure gen speed", () => {
    const ledger = new TempoLedger();
    // 5 updates, 10 tokens each 100ms apart → 400ms window, 40 tokens → 100 tok/s.
    feed(ledger, [
      { gap: 100, output: 10 },
      { gap: 100, output: 20 },
      { gap: 100, output: 30 },
      { gap: 100, output: 40 },
      { gap: 100, output: 50 },
    ]);
    const r = ledger.tps("claude-x", noCap);
    expect(r.tps).toBeCloseTo(100, 0);
    expect(r.learnable).toBe(true);
    expect(r.ttftMs).toBe(100); // first update 100ms after turn start
  });

  it("fallback branch: 2 updates over ≥200ms under-estimate over the full window", () => {
    const ledger = new TempoLedger();
    feed(ledger, [
      { gap: 100, output: 50 },
      { gap: 300, output: 110 },
    ]);
    const r = ledger.tps("claude-x", noCap);
    // 60 tokens over 300ms window = 200 tok/s (fallback still reports it).
    expect(r.tps).toBeCloseTo(200, 0);
  });

  it("degrades to `—` when the host buffers updates into one lump", () => {
    const ledger = new TempoLedger();
    feed(ledger, [{ gap: 300, output: 500 }]); // single update = no window
    const r = ledger.tps("claude-x", noCap);
    expect(r.tps).toBeUndefined();
    expect(ledger.ttftMs()).toBe(300);
  });

  it("a stall breaks the primary branch (falls back to full window)", () => {
    const gate = gateTps(
      [
        { at: 0, produced: 10 },
        { at: 100, produced: 20 },
        { at: 200, produced: 30 },
        { at: 300, produced: 40 },
        { at: 400, produced: 50 },
      ],
      1, // one stall recorded
    );
    expect(gate.branch).toBe("fallback");
  });

  it("caps + sanity: clamps to the model cap, nulls the implausible", () => {
    expect(sanitizeTps(500, 400)).toBe(400); // clamp to cap
    expect(sanitizeTps(120, 400)).toBe(120); // under cap
    expect(sanitizeTps(MAX_PLAUSIBLE_TPS + 1, undefined)).toBeUndefined(); // glitch → null
    expect(modelTpsCap("claude-3.5")).toBe(400);
    expect(modelTpsCap("unknown-model")).toBeUndefined();
  });

  it("a tool-call turn is not learnable (clamped, never cap-setting)", () => {
    const ledger = new TempoLedger();
    feed(ledger, [
      { gap: 100, output: 10 },
      { gap: 100, output: 20 },
      { gap: 100, output: 30 },
      { gap: 100, output: 40 },
      { gap: 100, output: 50 },
    ]);
    ledger.markToolCall();
    expect(ledger.tps("claude-x", noCap).learnable).toBe(false);
  });

  it("STALL_MS threshold is respected across the window", () => {
    const ledger = new TempoLedger();
    ledger.turnStart(0);
    ledger.messageStart(0);
    ledger.messageUpdate(10, 100);
    ledger.messageUpdate(20, 100 + STALL_MS + 1); // this gap is a stall
    expect(ledger.tps("m", () => undefined).learnable).toBe(false);
  });

  it("renders `ttft … · gen …` and `—` for missing halves", () => {
    const withBoth: HudTempo = { ttftMs: 420, tps: 78 };
    expect(
      tempoSpans(withBoth)
        .map((s) => s.text)
        .join(""),
    ).toBe("ttft 420ms · gen 78 tok/s");
    const none: HudTempo = { tps: TPS_NONE };
    expect(
      tempoSpans(none)
        .map((s) => s.text)
        .join(""),
    ).toBe(`ttft ${TPS_NONE} · gen ${TPS_NONE}`);
    expect(formatDuration(420)).toBe("420ms");
    expect(formatDuration(1500)).toBe("1.5s");
  });
});

// ── session token counter + cache-hit-rate ───────────────────────────

describe("session counter + cache-hit", () => {
  const totals: SessionTotals = { input: 100, output: 40, cacheRead: 300, cacheWrite: 100 };

  it("computes CH% = cacheRead / (input + cacheRead + cacheWrite)", () => {
    // 300 / (100 + 300 + 100) = 60%.
    expect(cacheHitPercent(totals)).toBeCloseTo(60, 5);
    expect(cacheHitPercent(undefined)).toBeUndefined();
    expect(cacheHitPercent({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
  });

  it("shares the context-fill helper: >70 warn, >90 red", () => {
    expect(contextFillLevel(50)).toBe("ok");
    expect(contextFillLevel(70)).toBe("warn");
    expect(contextFillLevel(90)).toBe("red");
    expect(contextColor(50)).toBe("success");
    expect(contextColor(75)).toBe("warning");
    expect(contextColor(95)).toBe("error");
    expect(contextFillPercent({ tokens: 850, contextWindow: 1000, percent: null })).toBeCloseTo(85);
    expect(contextFillPercent(undefined)).toBeUndefined();
  });
});
