import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VERSION,
  openBoardCount,
  runBoard,
  toolActivity,
  type OverlayHost,
  type ExtensionContext,
  type ExtensionUIContext,
  type Theme,
  type UsageSnapshot,
  type UsageSnapshotOptions,
} from "@synthryn/sypi-coding-agent/extension-api";
import { resetOpenBoards } from "../../core/tui/board.ts";
import { cacheHitPercent, type SessionTotals } from "@synthryn/sypi-coding-agent/session-usage";
import { clampLines, visibleWidth } from "../../core/width.ts";
import { contextFillLevel, contextFillPercent } from "@synthryn/sypi-coding-agent/extension-api";
import { activeProfile, profilePath, resolveProfile, writeState } from "../../core/profile.ts";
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
  barCells,
  clearDiffCache,
  clearGitStatusCache,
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
  paint,
  parseShortstat,
  providerRow,
  readActiveAgent,
  readFuckit,
  readStatuslineSettings,
  resetStatuslineSettingsWarnings,
  readSubagentActive,
  readSubagentTps,
  readThinkingLevel,
  readUltracode,
  renderHud,
  renderLogo,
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
  type UsageRowOptions,
} from "./index.ts";
import {
  DEFAULT_USAGE_FRESHNESS_MS,
  readingStale,
  usageReading,
  type UsageReading,
} from "./usage.ts";
import type { UsageSurface as CoreUsageSurface } from "@synthryn/sypi-coding-agent/extension-api";
import {
  buildUsageGroups,
  createUsageBoard,
  formatSpan,
  USAGE_EMPTY,
  usageSummaryLine,
  type Fg,
  type UsageBoardDeps,
} from "./usage-board.ts";

const NOW = Date.parse("2026-07-13T12:00:00Z");

/**
 * Stand in for the tool extensions declaring themselves at registration. The
 * statusline holds no verb table of its own, so with nothing declared the
 * indicator is deliberately plain.
 */
const pathArg = (args: unknown): string => String((args as { path?: string }).path ?? "");
const commandArg = (args: unknown): string => String((args as { command?: string }).command ?? "");

function declareToolActivities(): void {
  toolActivity.declare("read", { verb: "reading", subject: pathArg });
  toolActivity.declare("edit", { verb: "editing", subject: pathArg });
  toolActivity.declare("bash", { verb: "running", subject: commandArg });
}

/** A fresh ledger reading with a 5h window and an optional 7d one. */
function reading(
  five: number,
  seven?: number,
  resetsAt?: string,
  extra: Partial<UsageReading> = {},
): UsageReading {
  return {
    label: "Claude",
    icon: ICONS.claude,
    observedAt: NOW,
    wasStale: false,
    windows: [
      {
        label: "5h",
        utilization: five,
        ...(resetsAt !== undefined ? { resetsAt: Date.parse(resetsAt) } : {}),
      },
      ...(seven !== undefined ? [{ label: "7d", utilization: seven }] : []),
    ],
    ...extra,
  };
}

function rowOpts(cells: number, compact = false): UsageRowOptions {
  return {
    now: NOW,
    cells,
    thresholds: DEFAULT_USAGE_THRESHOLDS,
    freshnessMs: DEFAULT_USAGE_FRESHNESS_MS,
    ...(compact ? { compact } : {}),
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

/** Board paint doubles: uncoloured, and the same «token:text» marker as above. */
const plainFg: Fg = (_color, t) => t;
const markerFg: Fg = (color, t) => `«${color}:${t}»`;

interface LegacySnapshot {
  provider: string;
  limits: Array<{
    provider?: string;
    scope: string;
    stale: boolean;
    expired: boolean;
    limit?: number;
    remaining?: number;
    remainingFraction?: number;
    status?: string;
    resetsAt?: number;
  }>;
  blocked: boolean;
  blockedUntil?: number;
  windows: Array<{
    provider: string;
    window: string;
    utilization: number;
    peakUtilization: number;
    rollovers: number;
    stale: boolean;
    expired: boolean;
    resetsAt?: number;
  }>;
}

interface LegacyUsageSurfaceRow {
  id: string;
  label: string;
  icon: string;
  observedAt: number;
  snapshot: LegacySnapshot;
}

function surfaceOf(rows: LegacyUsageSurfaceRow[]): CoreUsageSurface {
  return {
    rows: rows.map((row) => ({
      id: row.id,
      label: row.label,
      icon: row.icon,
      observedAt: row.observedAt,
      items: [
        ...row.snapshot.windows.map((window) => ({
          kind: "window" as const,
          name: window.window,
          utilization: window.utilization,
          peakUtilization: window.peakUtilization,
          rollovers: window.rollovers,
          stale: window.stale,
          expired: window.expired,
          ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
        })),
        ...row.snapshot.limits.map((limit) => ({
          kind: "limit" as const,
          name: limit.scope,
          stale: limit.stale,
          expired: limit.expired,
          ...(limit.limit === undefined ? {} : { limit: limit.limit }),
          ...(limit.remaining === undefined ? {} : { remaining: limit.remaining }),
          ...(limit.remainingFraction === undefined
            ? {}
            : { remainingFraction: limit.remainingFraction }),
          ...(limit.status === undefined ? {} : { status: limit.status }),
          ...(limit.resetsAt === undefined ? {} : { resetsAt: limit.resetsAt }),
        })),
      ],
      ...(row.snapshot.blocked && row.snapshot.blockedUntil !== undefined
        ? { blockedUntil: row.snapshot.blockedUntil }
        : {}),
    })),
    thresholds: { warn: 75, critical: 90 },
    freshnessMs: 600_000,
  };
}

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
    expect(formatReset(Date.parse("2026-07-13T14:04:00Z"), NOW)).toBe(`${ICONS.reset} 2h04`);
    expect(formatReset(Date.parse("2026-07-13T12:40:00Z"), NOW)).toBe(`${ICONS.reset} 40m`);
    expect(formatReset(Date.parse("2026-07-13T11:00:00Z"), NOW)).toBe(`${ICONS.reset} now`);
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
    const row = providerRow(reading(42, 18, "2026-07-13T14:04:00Z"), rowOpts(5));
    const flat = text(row);
    expect(flat).toContain(`${ICONS.claude} Claude`);
    expect(flat).toContain("5h ▓▓░░░ 42%");
    expect(flat).toContain("7d ▓░░░░ 18%");
    expect(flat).toContain(`${ICONS.reset} 2h04`);
    const bars = row.filter((span) => span.text.includes("▓") || span.text.includes("░"));
    expect(bars.every((span) => span.color === "success")).toBe(true);

    const noSeven = text(
      providerRow(
        reading(61, undefined, "2026-07-13T12:40:00Z", { label: "Grok", icon: ICONS.grok }),
        rowOpts(5),
      ),
    );
    expect(noSeven).not.toContain("7d");
    expect(noSeven).toContain("5h ▓▓▓░░ 61%");
  });

  it("colors bars by utilization level", () => {
    const hot = providerRow(reading(92), rowOpts(5));
    const barSpan = hot.find((span) => span.text.includes("▓"));
    expect(barSpan?.color).toBe("error");
  });

  it("renders the compact provider form: no icon, no inner ·, no reset — bars survive", () => {
    const compact = text(providerRow(reading(42, 18, "2026-07-13T14:00:00Z"), rowOpts(4, true)));
    expect(compact).toBe("Claude 5h ▓▓░░ 42% 7d ▓░░░ 18%");
    expect(compact).not.toContain(ICONS.claude);
    expect(compact).not.toContain(ICONS.reset);
  });

  it("a passed reset reads as refilled, not as the utilization it recorded", () => {
    const flat = text(providerRow(reading(96, undefined, "2026-07-13T11:00:00Z"), rowOpts(5)));
    expect(flat).toContain("5h refilled");
    expect(flat).not.toContain("96%");
    expect(flat).not.toContain("▓");
  });

  it("a stale reading marks every percent ? and drops its level colour", () => {
    const old = reading(92, 18, "2026-07-13T14:04:00Z", { observedAt: NOW - 40 * 60_000 });
    const row = providerRow(old, rowOpts(5));
    const flat = text(row);
    expect(flat).toContain("?92%");
    expect(flat).toContain("?18%");
    expect(flat).toContain("stale 40m");
    // 92% would normally paint `error`; a reading this old must not assert a level
    const bars = row.filter((span) => span.text.includes("▓"));
    expect(bars.every((span) => span.color === "dim")).toBe(true);

    // the `?` marker survives the compact form — the spelled-out age does not
    const narrow = text(providerRow(old, rowOpts(4, true)));
    expect(narrow).toContain("?92%");
    expect(narrow).not.toContain("stale");
  });

  it("the ledger's own stale verdict is never overridden by a fresher timestamp", () => {
    const fromLastSession = reading(42, undefined, undefined, { wasStale: true });
    expect(readingStale(fromLastSession, NOW, DEFAULT_USAGE_FRESHNESS_MS)).toBe(true);
    expect(text(providerRow(fromLastSession, rowOpts(5)))).toContain("?42%");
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
      reading(42, 18, "2026-07-13T14:04:00Z"),
      reading(8, undefined, "2026-07-13T16:00:00Z", { label: "OpenAI", icon: ICONS.openai }),
      reading(61, undefined, "2026-07-13T12:40:00Z", { label: "Grok", icon: ICONS.grok }),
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
      usage: [reading(42, 18, "2026-07-13T14:04:00Z")],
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

  it("labels the working indicator with the verb the tool declared", () => {
    declareToolActivities();
    expect(toolLabel("read", { path: "/x/manager.ts" })).toBe("reading manager.ts");
    expect(toolLabel("edit", { path: "a/b.ts" })).toBe("editing b.ts");
    // a tool that declared nothing gets no invented verb — the caller goes plain
    expect(toolLabel("mystery", {})).toBeUndefined();
    expect(toolLabel("bash", { cmd: "npm test" })).toBe("running");
    // command values are reduced to the program — they can carry secrets
    const secret = toolLabel("bash", { command: "mysql -uroot -phunter2 app_db" });
    expect(secret).toBe("running mysql");
    expect(secret).not.toContain("hunter2");
    // the amber pulse steps through theme tokens only — colors stay theme-driven
    expect(WORKING_FRAME_TOKENS.length).toBeGreaterThan(1);
    toolActivity.reset();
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

  it("usagePeak is the worst LIVE window across all providers", () => {
    const peak = (readings: UsageReading[]): number | undefined =>
      usagePeak(readings, NOW, DEFAULT_USAGE_FRESHNESS_MS)?.utilization;
    expect(peak([reading(42, 18), reading(8), reading(61)])).toBe(61);
    // a 7d window can be the peak
    expect(peak([reading(10, 88)])).toBe(88);
    expect(peak([])).toBeUndefined();
    // a window whose reset has passed refilled, so it is not the constraint
    expect(peak([reading(96, undefined, "2026-07-13T11:00:00Z"), reading(30)])).toBe(30);
    // …and when every window has refilled there is no peak to show at all
    expect(peak([reading(96, undefined, "2026-07-13T11:00:00Z")])).toBeUndefined();
    // the peak carries its reading's staleness so the pill can say so
    expect(
      usagePeak(
        [reading(61, undefined, undefined, { wasStale: true })],
        NOW,
        DEFAULT_USAGE_FRESHNESS_MS,
      ),
    ).toEqual({ utilization: 61, stale: true });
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
      usageThresholdsSet: false,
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
    // an unstated `thresholds.usage` leaves the levels to the ledger's own config
    expect(s.usageThresholdsSet).toBe(true);
    expect(readStatuslineSettings({}).usageThresholdsSet).toBe(false);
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
    resetStatuslineSettingsWarnings();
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
    resetStatuslineSettingsWarnings();
  });

  it("renders each segment, and drops each cleanly when its field is absent", () => {
    const full: HudState = {
      ...base,
      usageLimit: true,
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

  it("a live back-off leads line 1 and survives down to 20 columns", () => {
    const blocked: HudState = {
      ...base,
      usage: [reading(99, undefined, undefined, { blockedUntil: NOW + 180_000 })],
    };
    const wide = texts(renderHud(blocked, NOW, 400));
    expect(wide[0]).toContain(`${ICONS.warning} blocked 3m`);
    // it leads the line, ahead of the model cell, so truncation never eats it
    expect(wide[0]?.indexOf("blocked")).toBeLessThan(wide[0]?.indexOf("Opus") ?? 0);
    // Real ANSI is zero-width, so the clamp measures the span text — model that
    // rather than markerStyle, whose visible «…» markers eat the 20 columns.
    const narrow = clampLines(texts(renderHud(blocked, NOW, 20)), 20);
    expect(narrow[0]).toContain("blocked");
    for (const line of narrow) expect(visibleWidth(line)).toBeLessThanOrEqual(20);

    // a back-off that has already lapsed says nothing at all
    const past = { ...blocked, usage: [reading(99, undefined, undefined, { blockedUntil: NOW })] };
    expect(texts(renderHud(past, NOW, 400))[0]).not.toContain("blocked");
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
      usage: [reading(82)],
      usageLimit: true,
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

describe("startup logo", () => {
  // Real ANSI, not `«token:text»` markers: the logo makes width decisions on
  // its own styled output, and marker text would count toward that width.
  const CODES: Record<string, number> = { text: 31, accent: 32, muted: 33, dim: 34 };
  const paintToken = (color: string, t: string): string => `[${CODES[color] ?? 39}m${t}`;
  const theme = { fg: paintToken } as unknown as Theme;
  it("renders the two-tone SyPi wordmark at full width", () => {
    const lines = renderLogo(theme, 80);
    const art = lines.filter((l) => l.includes("█"));
    expect(art).toHaveLength(5);
    // SY painted in the foreground token, PI in the accent token
    expect(art[0]).toContain(paintToken("text", ""));
    expect(art[0]).toContain(paintToken("accent", ""));
    // subtitle present
    expect(lines.join("\n")).toContain(paintToken("muted", "personal coding agent"));
    // One authoritative package build version.
    expect(lines.join("\n")).toContain(`sypi v${VERSION}`);
    expect(lines.join("\n")).not.toContain(` · pi v${VERSION}`);
  });

  it("falls back to a compact mark on narrow terminals", () => {
    const lines = renderLogo(theme, 20);
    expect(lines.some((l) => l.includes("█"))).toBe(false);
    expect(lines.join("")).toContain(paintToken("text", "Sy"));
    expect(lines.join("")).toContain(paintToken("accent", "Pi"));
    expect(lines.join("")).toContain(`sypi v${VERSION}`);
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
    const narrow = renderLogo(theme, 30, { rows: 40, summary }).join("\n");
    expect(narrow).not.toContain("personal coding agent");
    expect(narrow).toContain(`sypi v${VERSION}`);
    expect(narrow).toContain(`${paintToken("accent", "69")} ${paintToken("muted", "extensions")}`);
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
      expect(lines[1]).toContain(paintToken("text", "Sy"));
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
  /** Slash commands the extension registered, by name. */
  commands: Map<string, RegisteredCommand>;
  /** Queued `ctx.ui.custom` results; a board mount shifts one (empty → Esc). */
  customQueue: unknown[];
  /** Every board component `ctx.ui.custom` was handed. */
  boards: Array<{ render: (width: number) => string[]; handleInput?: (data: string) => void }>;
  /** Package-owned usage snapshot returned to statusline surfaces. */
  usageSnapshot: UsageSnapshot;
  /** Options statusline passes to package snapshot reader. */
  usageReads: Array<UsageSnapshotOptions | undefined>;
}

interface RegisteredCommand {
  description?: string;
  getArgumentCompletions?: (prefix: string) => unknown;
  handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

function makeWorld(options?: {
  uiThemeName?: string;
  setThemeSuccess?: boolean;
  projectTrusted?: boolean;
}): World {
  const home = mkdtempSync(join(tmpdir(), "sypi-statusline-"));
  process.env["SYPI_CODING_AGENT_DIR"] = home;

  const handlers = new Map<string, Handler[]>();
  const themesSet: string[] = [];
  const notifications: Array<{ message: string; level: string | undefined }> = [];
  const statuses = new Map<string, string>();
  const working: Array<string | undefined> = [];
  const indicators: Array<{ frames?: string[]; intervalMs?: number } | undefined> = [];
  const commands = new Map<string, RegisteredCommand>();
  const customQueue: unknown[] = [];
  const boards: World["boards"] = [];
  const usageReads: Array<UsageSnapshotOptions | undefined> = [];
  const usageSnapshot: UsageSnapshot = {
    providers: [
      {
        id: "anthropic",
        label: "Claude",
        observedAt: Date.now(),
        items: [
          {
            kind: "window",
            name: "fiveHour",
            utilization: 42,
            peakUtilization: 42,
            rollovers: 0,
            stale: false,
            expired: false,
          },
        ],
      },
    ],
    warnAt: 75,
    criticalAt: 90,
    freshnessMs: 600_000,
  };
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
    commands,
    customQueue,
    boards,
    usageSnapshot,
    usageReads,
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
    registerCommand: (name: string, command: RegisteredCommand): void => {
      commands.set(name, command);
    },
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
    isProjectTrusted: (): boolean => options?.projectTrusted === true,
    get activeProfileName(): string {
      return activeProfile(home, options?.projectTrusted === true);
    },
    readScopedSettings: (name: string): Readonly<Record<string, unknown>> | undefined => {
      const profile = resolveProfile(home, options?.projectTrusted === true);
      const block = profile?.[name as keyof typeof profile];
      return typeof block === "object" && block !== null
        ? (block as Readonly<Record<string, unknown>>)
        : undefined;
    },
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
      custom: (
        factory: (
          tui: unknown,
          theme: unknown,
          keybindings: unknown,
          done: (value: unknown) => void,
        ) => { render: (width: number) => string[]; handleInput?: (data: string) => void },
      ): Promise<unknown> => {
        const resolved = customQueue.shift();
        boards.push(factory(fakeTui, fakeTheme, undefined, () => {}));
        return Promise.resolve(resolved);
      },
      runBoard: async (boardOptions: {
        factory: (
          tui: unknown,
          theme: unknown,
          keybindings: unknown,
          done: (value: undefined) => void,
        ) => { render: (width: number) => string[]; handleInput?: (data: string) => void };
      }): Promise<{ route: "overlay"; value: undefined }> => {
        boards.push(boardOptions.factory(fakeTui, fakeTheme, undefined, () => {}));
        return { route: "overlay", value: undefined };
      },
      readUsageSnapshot: async (readOptions?: UsageSnapshotOptions) => {
        usageReads.push(readOptions);
        return world.usageSnapshot;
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

function writeProjectProfile(cwd: string, body: Record<string, unknown>): void {
  const directory = join(cwd, ".sypi");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "profile.json"), `${JSON.stringify(body, null, 2)}\n`);
}

function writeProjectProfilePin(cwd: string, name: string): void {
  const directory = join(cwd, ".sypi");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "profile"), `${name}\n`);
}

describe("sypi-statusline extension wiring", () => {
  beforeEach(() => {
    clearDiffCache();
    clearGitStatusCache();
    resetOpenBoards();
    resetStatuslineSettingsWarnings();
    // "Date" is faked so advanceTimersByTime is the injected-clock seam for the
    // windowed tok/s tracker — tests drive time, never sleep.
    vi.useFakeTimers({
      toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    toolActivity.reset();
  });

  it("ignores a project statusline override and profile pin when the project is untrusted", async () => {
    const world = makeWorld();
    writeFileSync(
      profilePath("global"),
      `${JSON.stringify({ statusline: { contextMeter: false } })}\n`,
    );
    writeFileSync(
      profilePath("pinned"),
      `${JSON.stringify({ statusline: { contextMeter: true } })}\n`,
    );
    writeState({ activeProfile: "global" });
    writeProjectProfile(world.home, { statusline: { contextMeter: true } });
    writeProjectProfilePin(world.home, "pinned");

    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    expect((world.footer()?.render(400) ?? [])[0]).not.toContain(bar(37));
    expect((world.header()?.render(400) ?? []).join("")).toContain("global");
  });

  it("uses a trusted project statusline override and profile pin", async () => {
    const world = makeWorld({ projectTrusted: true });
    writeFileSync(
      profilePath("global"),
      `${JSON.stringify({ statusline: { contextMeter: false } })}\n`,
    );
    writeFileSync(
      profilePath("pinned"),
      `${JSON.stringify({ statusline: { contextMeter: false } })}\n`,
    );
    writeState({ activeProfile: "global" });
    writeProjectProfile(world.home, { statusline: { contextMeter: true } });
    writeProjectProfilePin(world.home, "pinned");

    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    expect((world.footer()?.render(400) ?? [])[0]).toContain(bar(37));
    expect((world.header()?.render(400) ?? []).join("")).toContain("pinned");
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

  it("registers /usage: bare opens a board, an argument takes the one-line fast path", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);

    const usage = world.commands.get("usage");
    expect(usage).toBeDefined();
    expect(usage?.description).toContain("/usage");

    await usage?.handler("", world.ctx);
    expect(world.boards).toHaveLength(1);
    expect(world.boards[0]?.render(70).join("\n")).toContain("42%");

    await usage?.handler("anthropic", world.ctx);
    const fast = world.notifications.at(-1);
    expect(fast?.level).toBe("info");
    expect(fast?.message).toContain("Claude 5h 42%");
    expect(world.usageReads).toEqual([{ refresh: true }, { refresh: true }]);
    // the fast path does not mount a second board
    expect(world.boards).toHaveLength(1);
  });

  it("/usage names the providers it knows when handed one it does not", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.commands.get("usage")?.handler("nope", world.ctx);
    const notice = world.notifications.at(-1);
    expect(notice?.level).toBe("error");
    expect(notice?.message).toBe(
      'usage: unknown provider "nope" - try one of anthropic, openai, xai',
    );
    expect(world.boards).toHaveLength(0);
  });

  it("the footer carries package snapshot reading", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    activateStatuslineProfile({ usageLimit: true });
    world.usageSnapshot = {
      providers: [
        {
          id: "anthropic",
          label: "Claude",
          observedAt: Date.now(),
          items: [
            {
              kind: "window",
              name: "fiveHour",
              utilization: 88,
              peakUtilization: 88,
              rollovers: 0,
              stale: false,
              expired: false,
              resetsAt: Date.now() + 3_600_000,
            },
          ],
        },
      ],
      warnAt: 75,
      criticalAt: 90,
      freshnessMs: 600_000,
    };
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    await world.emit("turn_end", { type: "turn_end" });

    expect(world.usageReads).toContainEqual(undefined);
    expect(world.usageReads).not.toContainEqual({ refresh: true });
    const lines = world.footer()?.render(400) ?? [];
    expect(lines[1]).toContain("5h");
    expect(lines[1]).toContain("88%");
    // peak pill grades against package snapshot thresholds (75/90)
    expect(lines[0]).toContain(`«warning:${ICONS.gauge} 88%»`);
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
    declareToolActivities();
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read",
      args: { path: "/repo/manager.ts" },
    });
    expect(world.working.at(-1)).toBe("reading manager.ts · 0s");

    // the 1s tick advances the elapsed suffix without new events
    vi.advanceTimersByTime(2_000);
    expect(world.working.at(-1)).toBe("reading manager.ts · 2s");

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
    // command value is reduced to the program — never the raw command
    expect(world.working.at(-1)).toMatch(/^running · \d+s$/u);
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

  it("does not carry a live tool activity across TUI sessions", async () => {
    declareToolActivities();
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    await world.emit("tool_execution_start", {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "read",
      args: { path: "/repo/stale.ts" },
    });
    expect(world.working.at(-1)).toContain("reading stale.ts");

    await world.emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
    expect(world.working.at(-1)).toBeUndefined();
    await world.emit("session_start", { type: "session_start", reason: "resume" });
    await world.emit("agent_start", { type: "agent_start" });

    expect(world.working.at(-1)).toBeUndefined();
    expect(toolActivity.current()).toBeUndefined();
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

  it("shows a separator rule while a package-routed board is open", async () => {
    const world = makeWorld();
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const before = world.footer()?.render(400) ?? [];
    expect(before[0]).not.toContain("─");

    let close: (() => void) | undefined;
    const pending = runBoard<undefined>({
      runtime: { hasUI: true, mode: "tui" },
      host: {
        custom: () =>
          new Promise<undefined>((resolve) => {
            close = () => resolve(undefined);
          }),
      } as unknown as OverlayHost,
      factory: () => ({ render: () => ["list"], invalidate: (): void => {} }),
      frame: { title: "test", cancelValue: () => undefined },
      dialog: async () => undefined,
      headless: () => undefined,
    });
    await vi.waitFor(() => expect(openBoardCount()).toBe(1));
    const during = world.footer()?.render(400) ?? [];
    expect(during[0]).toContain("«dim:───");
    expect(during[1]).toContain("«accent:Claude Test»");

    if (close === undefined) throw new Error("board host did not expose its close callback");
    close();
    await pending;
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

  it("does nothing outside the TUI (print/rpc modes)", async () => {
    const world = makeWorld();
    (world.ctx as { mode: string }).mode = "print";
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });
    expect(world.footer()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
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

  it("discards a deferred fill from the session before reload", async () => {
    const world = makeWorld();
    const firstCwd = world.ctx.cwd;
    let releaseFirst: (() => void) | undefined;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    (world.pi as { exec: unknown }).exec = async (
      _cmd: string,
      args: string[],
    ): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> => {
      const cwd = args[1];
      if (cwd === firstCwd) await firstBlocked;
      return {
        stdout: args.includes("rev-parse") ? (cwd === firstCwd ? "stale" : "current") : "0",
        stderr: "",
        code: 0,
        killed: false,
      };
    };
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    const nextCwd = join(world.home, "reload");
    world.ctx = {
      ...world.ctx,
      cwd: nextCwd,
      model: { name: "Reloaded Model" },
    } as ExtensionContext;
    await world.emit("session_start", { type: "session_start", reason: "reload" });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((world.footer()?.render(400) ?? []).join("")).toContain("current");

    expect(releaseFirst).toBeDefined();
    releaseFirst?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const reloaded = (world.footer()?.render(400) ?? []).join("");
    expect(reloaded).toContain("Reloaded Model");
    expect(reloaded).toContain("current");
    expect(reloaded).not.toContain("stale");
  });

  it("discards deferred TUI work when the session switches to print mode", async () => {
    const world = makeWorld();
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    (world.pi as { exec: unknown }).exec = async (
      _cmd: string,
      args: string[],
    ): Promise<{ stdout: string; stderr: string; code: number; killed: boolean }> => {
      await blocked;
      return {
        stdout: args.includes("rev-parse") ? "stale" : "0",
        stderr: "",
        code: 0,
        killed: false,
      };
    };
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

    world.ctx = { ...world.ctx, mode: "print" } as ExtensionContext;
    await world.emit("session_start", { type: "session_start", reason: "mode_change" });
    expect(release).toBeDefined();
    release?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect((world.footer()?.render(400) ?? []).join("")).not.toContain("stale");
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

  it("a mistyped statusline key never zeroes the rest of the block", async () => {
    const world = makeWorld();
    // `latency: "yes"` is a typo; `follow: true` is valid — the block survives it
    writeFileSync(
      profilePath("nite"),
      `${JSON.stringify({ statusline: { latency: "yes", follow: true } }, null, 2)}\n`,
    );
    writeState({ activeProfile: "nite" });
    statusline(world.pi as Parameters<typeof statusline>[0]);
    await world.emit("session_start", { type: "session_start", reason: "startup" });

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

// ── /usage board ─────────────────────────────────────────────────────

describe("usage board", () => {
  const HOUR = 3_600_000;

  function snapshot(
    provider: string,
    windows: Array<{
      window: string;
      utilization: number;
      peakUtilization?: number;
      resetsAt?: number;
      rollovers?: number;
      stale?: boolean;
      expired?: boolean;
    }>,
    extra: Partial<LegacySnapshot> = {},
  ): LegacySnapshot {
    return {
      provider,
      limits: [],
      blocked: false,
      windows: windows.map((w) => ({
        provider,
        window: w.window,
        utilization: w.utilization,
        peakUtilization: w.peakUtilization ?? w.utilization,
        rollovers: w.rollovers ?? 0,
        stale: w.stale ?? false,
        expired: w.expired ?? false,
        level: "ok" as const,
        ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt, resetsInMs: w.resetsAt - NOW } : {}),
      })),
      ...extra,
    };
  }

  function row(
    overrides: Partial<LegacyUsageSurfaceRow> & { snapshot: LegacySnapshot },
  ): LegacyUsageSurfaceRow {
    return {
      id: "anthropic",
      label: "Claude",
      icon: ICONS.claude,
      observedAt: NOW,
      ...overrides,
    };
  }

  function board(surface: CoreUsageSurface, fg: Fg = plainFg, extra: Partial<UsageBoardDeps> = {}) {
    return createUsageBoard({
      surface,
      thresholds: DEFAULT_USAGE_THRESHOLDS,
      fg,
      now: () => NOW,
      refresh: () => Promise.resolve(surface),
      requestRender: () => {},
      done: () => {},
      ...extra,
    });
  }

  const live = surfaceOf([
    row({
      snapshot: snapshot("anthropic", [
        {
          window: "fiveHour",
          utilization: 42,
          peakUtilization: 58,
          rollovers: 3,
          resetsAt: NOW + 2 * HOUR,
        },
        { window: "sevenDay", utilization: 18 },
      ]),
    }),
  ]);

  it("formats a span at every scale it has to read at a glance", () => {
    expect(formatSpan(45_000)).toBe("45s");
    expect(formatSpan(12 * 60_000)).toBe("12m");
    expect(formatSpan(2 * HOUR + 4 * 60_000)).toBe("2h04");
    expect(formatSpan(3 * 24 * HOUR + 4 * HOUR)).toBe("3d04");
    expect(formatSpan(0)).toBe("now");
    expect(formatSpan(Number.NaN)).toBe("now");
  });

  it("groups every window and bucket a provider has, and drops a silent provider", () => {
    const groups = buildUsageGroups(
      surfaceOf([
        row({ snapshot: snapshot("anthropic", [{ window: "fiveHour", utilization: 42 }]) }),
        row({ id: "openai", label: "OpenAI", snapshot: snapshot("openai", []) }),
      ]),
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.label).toBe("Claude");
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["5h"]);
  });

  it("keeps a blocked provider even with nothing else recorded", () => {
    const groups = buildUsageGroups(
      surfaceOf([
        row({
          snapshot: snapshot("anthropic", [], { blocked: true, blockedUntil: NOW + 180_000 }),
        }),
      ]),
      NOW,
    );
    expect(groups[0]?.blockedMs).toBe(180_000);
    expect(groups[0]?.items).toEqual([]);
    // a block notice IS the section header, so it still reaches the screen
    const blocked = surfaceOf([
      row({ snapshot: snapshot("anthropic", [], { blocked: true, blockedUntil: NOW + 180_000 }) }),
    ]);
    expect(board(blocked).render(70).join("\n")).toContain("blocked - retry in 3m");
  });

  it("turns a snapshot row into a footer reading, ordering 5h before 7d", () => {
    const source = surfaceOf([
      row({
        snapshot: snapshot("anthropic", [
          { window: "sevenDay", utilization: 18 },
          { window: "fiveHour", utilization: 42, resetsAt: NOW + 2 * HOUR, stale: true },
        ]),
      }),
    ]);
    const sourceRow = source.rows.at(0);
    if (sourceRow === undefined) throw new Error("expected usage source row");
    const built = usageReading(sourceRow);
    expect(built?.windows.map((cell) => cell.label)).toEqual(["5h", "7d"]);
    expect(built?.wasStale).toBe(true);
    expect(built?.observedAt).toBe(NOW);
    // a provider with nothing recorded and no live block has nothing to say
    const emptyRow = surfaceOf([row({ snapshot: snapshot("anthropic", []) })]).rows.at(0);
    if (emptyRow === undefined) throw new Error("expected empty usage source row");
    expect(usageReading(emptyRow)).toBeUndefined();
  });

  it("draws a row per window and expands the focused one with what a sample cannot say", () => {
    const lines = board(live).render(70);
    expect(lines.join("\n")).toContain("Claude");
    expect(lines.some((line) => line.includes("5h") && line.includes("42%"))).toBe(true);
    expect(lines.some((line) => line.includes("resets 2h00"))).toBe(true);
    // the focused row (the first) expands in place
    expect(lines.join("\n")).toContain("peak 58% this window");
    expect(lines.join("\n")).toContain("3 rollovers seen");
    // …and the unfocused one does not
    expect(lines.filter((line) => line.includes("peak "))).toHaveLength(1);
  });

  it("moves focus with the arrow keys, and expansion follows it", () => {
    const view = board(live);
    view.render(70);
    view.handleInput?.("\x1b[B"); // down
    const lines = view.render(70).join("\n");
    expect(lines).toContain("→ 7d");
    expect(lines).not.toContain("→ 5h");
  });

  it("is operable by mouse: a rendered row hit-tests to its item and a click focuses it", () => {
    const view = board(live);
    const lines = view.render(70);
    const target = view.mouseTarget;
    const sevenDayRow = lines.findIndex((line) => line.includes("7d"));
    expect(target.hitTest(sevenDayRow)).toBe(1);
    // a header/detail line is not an item
    expect(target.hitTest(0)).toBeUndefined();
    target.activate(1);
    expect(view.render(70).join("\n")).toContain("→ 7d");
    // the wheel moves the same cursor the arrows do
    target.scrollBy(-1);
    expect(view.render(70).join("\n")).toContain("→ 5h");
  });

  it("says stale and refilled instead of showing an aged number as current", () => {
    const aged = surfaceOf([
      row({
        snapshot: snapshot("anthropic", [
          { window: "fiveHour", utilization: 92, stale: true },
          { window: "sevenDay", utilization: 71, expired: true, resetsAt: NOW - HOUR },
        ]),
      }),
    ]);
    // markerFg renders colours as visible «…» text, so render wide enough that
    // the width clamp (real ANSI is zero-width) never truncates the assertion.
    const painted = board(aged, markerFg).render(240).join("\n");
    expect(painted).toContain("stale");
    expect(painted).toContain("refilled");
    // a stale 92% must not assert a level colour
    expect(painted).not.toContain("«error:");
    expect(painted).not.toContain("71%");
  });

  it("says what happened and what to do when there is nothing, and when a refresh fails", async () => {
    expect(board(surfaceOf([])).render(100).join("\n")).toContain(USAGE_EMPTY);

    const failing = board(live, plainFg, {
      refresh: () => Promise.reject(new Error("auth.json is unreadable")),
    });
    failing.render(70);
    failing.handleInput?.("r");
    expect(failing.render(70)[0]).toContain("refreshing");
    // drain the refresh's microtask chain — no wall clock involved
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(failing.render(70)[0]).toBe("refresh failed - auth.json is unreadable");
  });

  it("stays inside 20 columns and still carries the label and the number", () => {
    const view = board(live);
    for (const width of [20, 28, 46, 70, 120]) {
      for (const line of view.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
    const narrow = view.render(20).join("\n");
    expect(narrow).toContain("5h");
    expect(narrow).toContain("42%");
  });

  it("draws rate-limit buckets beside the windows, metering what is gone", () => {
    const withLimit = surfaceOf([
      row({
        snapshot: snapshot("anthropic", [{ window: "fiveHour", utilization: 42 }], {
          limits: [
            {
              provider: "anthropic",
              scope: "input-tokens",
              limit: 1000,
              remaining: 940,
              remainingFraction: 0.94,
              expired: false,
              stale: false,
            },
          ],
        }),
      }),
    ]);
    const view = board(withLimit);
    expect(view.render(70).join("\n")).toContain("input-tokens");
    expect(view.render(70).join("\n")).toContain("940/1000 left");
    // the label column grows for the longer scope, and the denominator drops
    // once the frame can no longer hold it
    const narrow = view.render(20).join("\n");
    expect(narrow).toContain("940 left");
    expect(narrow).not.toContain("1000");
    // a bucket is focusable like any other row
    expect(view.mouseTarget.hitTest(view.render(70).findIndex((l) => l.includes("input-")))).toBe(
      1,
    );
  });

  it("renders a blocked provider with the remedy, not just the fact", () => {
    const blocked = surfaceOf([
      row({
        snapshot: snapshot("anthropic", [{ window: "fiveHour", utilization: 99 }], {
          blocked: true,
          blockedUntil: NOW + 180_000,
        }),
      }),
    ]);
    expect(board(blocked).render(70).join("\n")).toContain("blocked - retry in 3m");
  });

  it("summarises to one line for a host with no UI", () => {
    expect(usageSummaryLine(live, NOW)).toBe("usage: Claude 5h 42% · 7d 18% · resets 2h00");
    expect(usageSummaryLine(surfaceOf([]), NOW)).toBe(`usage: ${USAGE_EMPTY}`);
  });
});
