/**
 * jardopi-statusline — themed HUD footer + maple theme (PLAN ext #8, H2).
 *
 * Replaces Pi's built-in footer (`ctx.ui.setFooter`) with a single jardopi
 * statusline below the chat/editor — no duplicate footers. A module-owned 1s
 * timer (plus throttled `message_update`) keeps it live so CPU/MEM, tps, the
 * session clock, and reset countdowns move without a turn boundary. Two lines
 * (T-135): line 1 is hard segment cells separated by U+258F on a subtle chip
 * background, line 2 is soft `·`-separated groups; segments drop right-to-left
 * when the terminal narrows (agents pill / cwd first), sticky ones (cost,
 * cache, the first provider's 5h+7d bars) compact instead of dropping:
 *   L1: <icon> model effort ▏ ctx N% window ▏ tok/s (+sub) ▏ branch ▏ profile ▏ agents pill
 *   L2: $cost session · cache N% · ↑/↓ tokens · Claude 5h <bar> N% · 7d <bar> N% · elapsed · CPU/MEM · goal · ~/dir
 *   warnings row (only when active): /fuckit bypass · ULTRACODE
 * The interactive working indicator (T-137) is themed too: an amber pulse
 * (theme-token-colored frames via `setWorkingIndicator`) plus a live message
 * (`setWorkingMessage`) naming the running tool ("Reading manager.ts"), or
 * "N agents live", with elapsed seconds — reset at turn end.
 * Bars scale with the terminal width; all colors come from theme tokens, so the
 * HUD follows the active theme. Ships the "maple" theme; on session start it
 * seeds a user-editable copy at `jardopi/themes/maple.json` (write-if-absent,
 * T-116), copies THAT into Pi's custom-themes dir (a derived mirror, not
 * authoritative), and applies the active profile's theme (default "maple"). Rendering is pure and unit-tested; host CPU/MEM sampling
 * uses node:os builtins only, cached ~1s. Cross-extension state (/fuckit,
 * subagent usage, ultracode) is read from session entries only (L1).
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, freemem, homedir, loadavg, totalmem } from "node:os";
import { basename, join, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
  Theme,
  ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { VERSION } from "@earendil-works/pi-coding-agent";
import {
  activeProfile,
  agentDir,
  cacheHitPercent,
  clampLines,
  CONTEXT_RED_PCT,
  CONTEXT_WARN_PCT,
  contextFillLevel,
  createTpsTracker,
  getUsage,
  readJsonState,
  readProfile,
  sessionCost,
  sessionTotals,
  stateDir,
  visibleWidth,
  writeJsonState,
  type ProviderUsage,
  type UsageWindow,
} from "../../core/index.ts";
import { modelTpsCap, TempoLedger, TPS_NONE } from "./tempo.ts";

/** The factory Pi's `ctx.ui.setFooter` expects (tui, theme, footerData) => Component. */
type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
/** A background token name (`ThemeBg` is not re-exported, so derive it from Theme.bg). */
type ThemeBgToken = Parameters<Theme["bg"]>[0];
/**
 * The slice of Pi's Theme the pure renderer needs (fake-able in tests). `bg`
 * is optional: without it, chip backgrounds degrade to color-only segments.
 */
export type HudStyle = Pick<Parameters<FooterFactory>[1], "fg"> &
  Partial<Pick<Parameters<FooterFactory>[1], "bg">>;

/** One colored fragment of a statusline line (optional chip background). */
export interface Span {
  color: ThemeColor;
  text: string;
  bg?: ThemeBgToken;
}

const THEME_NAME = "maple";

/**
 * Nerd Font glyphs (single-unit BMP private-use codepoints — the user runs an
 * NF-patched terminal). Kept as named constants; exported so tests reference
 * them by name instead of magic characters.
 */
export const ICONS = {
  cpu: "",
  mem: "",
  branch: "",
  elapsed: "",
  reset: "",
  effort: "",
  warning: "",
  context: "",
  cache: "",
  ultra: "",
  agent: "",
  claude: "",
  openai: "",
  grok: "",
  working: "\u{f111}",
  // T-237 enhancement pack (FontAwesome private-use glyphs; NF-patched terminal).
  latency: "\u{f1da}", // fa history - last-turn latency
  gauge: "\u{f012}", // fa signal - usage-limit peak pill
  follow: "\u{f05b}", // fa crosshairs - file:line the agent is touching (Zed follow)
  egress: "\u{f0ac}", // fa globe - egress-ledger host count
} as const;

const PROVIDERS: Array<{ id: string; label: string; icon: string }> = [
  { id: "anthropic", label: "Claude", icon: ICONS.claude },
  { id: "openai", label: "OpenAI", icon: ICONS.openai },
  { id: "xai", label: "Grok", icon: ICONS.grok },
];
const SEP: Span = { color: "dim", text: " · " };
/** Hard cell separator for line 1 (U+258F LEFT ONE EIGHTH BLOCK). */
const CELL_SEP: Span = { color: "dim", text: "▏" };
/** Chip background for line-1 segment cells (subtle, theme-driven). */
const CELL_BG: ThemeBgToken = "customMessageBg";

export interface DiffStat {
  files: number;
  insertions: number;
  deletions: number;
}

/**
 * Per-segment warn/critical thresholds (percent). A value ≥ `critical` colors a
 * segment red, ≥ `warn` amber, else green — see {@link thresholdColor}. Sourced
 * from the active profile (T-237) so a night profile can run quieter.
 */
export interface Thresholds {
  warn: number;
  critical: number;
}

/** T-237 egress-ledger reading: distinct-host count + the freshly-seen host to flag. */
export interface EgressReading {
  /** Distinct hosts touched this session. */
  count: number;
  /** The most-recently-touched host, present ONLY when it was first-seen (flag it). */
  newHost?: string;
}

/** T-192 tempo reading for the HUD: TTFT (ms) + gated gen-speed (`—` when unavailable). */
export interface HudTempo {
  ttftMs?: number;
  tps: number | typeof TPS_NONE;
}

export interface HudState {
  modelName: string;
  /** Provider icon shown before the model name (when the provider is known). */
  modelIcon?: string;
  effort?: string;
  contextPercent?: number;
  /** Model context-window size in tokens (the "1.0M" after `ctx N%`). */
  contextWindow?: number;
  tokensUp?: number;
  tokensDown?: number;
  cacheHitPercent?: number;
  costUsd?: number;
  /** Main-agent tokens/sec over the recent streaming window. */
  tps?: number;
  /** T-192 tempo ledger (TTFT + gated gen-speed), shown only when the profile enables it. */
  tempo?: HudTempo;
  /** Subagent tokens/sec (the `(+M)` suffix) — already converted from the heartbeat window. */
  subagentTps?: number;
  profile: string;
  dir?: string;
  branch?: string;
  unpushed?: number;
  diff?: DiffStat;
  /** Session start epoch ms (for the elapsed clock). */
  sessionStartMs?: number;
  goal?: string;
  /** The agent the session is acting as (jardopi.subagents.active); omitted for the neutral default. */
  activeAgent?: string;
  /** The subagents footer pill set via ctx.ui.setStatus (read off FooterDataProvider). */
  agentsPill?: string;
  usage: Array<{ label: string; icon?: string; usage: ProviderUsage }>;
  sys?: SysStats;
  /** /fuckit permission bypass is active. */
  bypass?: boolean;
  /** Ultracode mode is active. */
  ultracode?: boolean;
  /** T-237 last-turn latency (wall-clock turn_start→turn_end), in ms. */
  lastTurnMs?: number;
  /** T-237 usage-limit peak: the max utilization across all authed provider windows. */
  usagePeak?: number;
  /** T-237 warn/critical thresholds for the usage-limit pill (profile-driven). */
  usageThresholds?: Thresholds;
  /** T-237 render the context cell as a fill meter (bar) rather than bare `ctx N%`. */
  contextMeter?: boolean;
  /** T-237 warn/critical thresholds for the context meter (profile-driven). */
  contextThresholds?: Thresholds;
  /** T-237 follow-in-statusline: the `basename[:line]` the agent is currently touching. */
  follow?: string;
  /** T-237 egress ledger: distinct hosts touched this session, first-seen flagged. */
  egress?: EgressReading;
}

// ── pure rendering ──────────────────────────────────────────────────────────

/** A `cells`-wide utilization bar (default 5 cells). */
export function bar(utilization: number, cells: number = 5): string {
  const filled = Math.max(0, Math.min(cells, Math.round((utilization / 100) * cells)));
  return "▓".repeat(filled) + "░".repeat(cells - filled);
}

/** Width-proportional bar cell count, clamped to [5, 20], so bars grow with the terminal. */
export function barCells(columns: number): number {
  return Math.max(5, Math.min(20, Math.round(columns / 12)));
}

/** Inline (line-2) bar cell count — smaller than full-width rows, clamped to [4, 8]. */
export function inlineBarCells(columns: number): number {
  return Math.max(4, Math.min(8, Math.round(columns / 24)));
}

/** Theme token for a subscription-window utilization percentage. */
export function usageColor(utilization: number): ThemeColor {
  if (utilization >= 90) return "error";
  if (utilization >= 70) return "warning";
  return "success";
}

/** Theme token for a host-load percentage (CPU/MEM). */
export function levelColor(percent: number): ThemeColor {
  if (percent >= 95) return "error";
  if (percent >= 85) return "warning";
  return "muted";
}

/**
 * Theme token for the context-window fill — delegates to the shared core
 * `contextFillLevel` helper (T-190/T-194: one helper, both the ambient `ctx N%`
 * cell and the session counter's fill color consume it) mapped to maple tokens.
 */
export function contextColor(percent: number): ThemeColor {
  switch (contextFillLevel(percent)) {
    case "red":
      return "error";
    case "warn":
      return "warning";
    default:
      return "success";
  }
}

/**
 * Default usage-limit thresholds — match the legacy {@link usageColor} 70/90
 * split so the pill colors identically until a profile overrides them (T-237).
 */
export const DEFAULT_USAGE_THRESHOLDS: Thresholds = { warn: 70, critical: 90 };
/**
 * Default context-meter thresholds — the shared core zones (`CONTEXT_WARN_PCT` /
 * `CONTEXT_RED_PCT`), so the meter's color matches the bare `ctx N%` cell until a
 * profile overrides them (T-237).
 */
export const DEFAULT_CONTEXT_THRESHOLDS: Thresholds = {
  warn: CONTEXT_WARN_PCT,
  critical: CONTEXT_RED_PCT,
};

/** Theme token for a percentage against tunable warn/critical thresholds (T-237). */
export function thresholdColor(percent: number, thresholds: Thresholds): ThemeColor {
  if (percent >= thresholds.critical) return "error";
  if (percent >= thresholds.warn) return "warning";
  return "success";
}

/** Reset countdown with a spaced reset icon: `<icon> 2h04` / `<icon> 40m` / `<icon> now`. */
export function formatReset(resetsAt: string | undefined, now: number): string {
  if (resetsAt === undefined) return "";
  const ms = Date.parse(resetsAt) - now;
  if (Number.isNaN(ms) || ms <= 0) return `${ICONS.reset} now`;
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${ICONS.reset} ${h}h${String(m).padStart(2, "0")}` : `${ICONS.reset} ${m}m`;
}

/** Compact token count: 1200 → "1.2k", 340000 → "340k", 2500000 → "2.5M". */
export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/** GiB with one decimal under 10: 16 GiB → "16", 3.5 GiB → "3.5". */
export function formatGib(bytes: number): string {
  const gib = bytes / 2 ** 30;
  return gib >= 10 ? String(Math.round(gib)) : gib.toFixed(1);
}

/** Session duration: `<1m` / `23m` / `1h23m`. */
export function formatElapsed(ms: number): string {
  if (Number.isNaN(ms) || ms < 60_000) return "<1m";
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m`;
}

/** The `(+M)` tps suffix and main rate, or undefined when neither is present. */
function tpsText(tps: number | undefined, sub: number | undefined): string | undefined {
  const hasMain = tps !== undefined;
  const hasSub = sub !== undefined && sub > 0;
  if (!hasMain && !hasSub) return undefined;
  const main = `${Math.round(tps ?? 0)} tok/s`;
  // `sub` is already a per-second rate (see readSubagentTps); round for display.
  return hasSub ? `${main} (+${formatTokens(Math.round(sub))})` : main;
}

/** A short duration for TTFT: `420ms` under a second, else `1.2s`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Last-turn latency for the HUD (T-237): `420ms` under a second, `12.3s` under a
 * minute, else `1m03s`. Longer than {@link formatDuration} tolerates because a
 * turn (thinking + tools) can run for minutes.
 */
export function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** T-192 tempo segment: `ttft 420ms · gen 78 tok/s` (either half `—` when unavailable). */
export function tempoSpans(tempo: HudTempo): Span[] {
  const spans: Span[] = [
    { color: "muted", text: "ttft " },
    { color: "text", text: tempo.ttftMs !== undefined ? formatDuration(tempo.ttftMs) : TPS_NONE },
    { color: "dim", text: " · " },
    { color: "muted", text: "gen " },
    {
      color: "text",
      text: typeof tempo.tps === "number" ? `${Math.round(tempo.tps)} tok/s` : TPS_NONE,
    },
  ];
  return spans;
}

function windowSpans(
  label: string,
  window: UsageWindow | undefined,
  cells: number,
): Span[] | undefined {
  if (window === undefined) return undefined;
  return [
    { color: "muted", text: `${label} ` },
    { color: usageColor(window.utilization), text: bar(window.utilization, cells) },
    { color: "muted", text: ` ${Math.round(window.utilization)}%` },
  ];
}

/**
 * One provider's usage as a line-2 segment: `<icon> Claude 5h <bar> 42% · 7d
 * <bar> 18%  <reset>`. Compact form (width-degraded sticky segments) drops the
 * icon, the inner `·`, and the reset countdown so the bars themselves survive.
 */
export function providerRow(
  label: string,
  icon: string,
  usage: ProviderUsage,
  now: number,
  cells: number,
  compact: boolean = false,
): Span[] {
  const name = icon === "" || compact ? label : `${icon} ${label}`;
  const segments = [
    windowSpans("5h", usage.fiveHour, cells),
    windowSpans("7d", usage.sevenDay, cells),
  ].filter((segment): segment is Span[] => segment !== undefined);
  const spans: Span[] = [{ color: "text", text: name }];
  if (segments.length === 0) return spans;
  segments.forEach((segment, i) => {
    spans.push({ color: "dim", text: i === 0 ? " " : compact ? " " : " · " });
    spans.push(...segment);
  });
  if (!compact) {
    const reset = formatReset(usage.fiveHour?.resetsAt ?? usage.sevenDay?.resetsAt, now);
    if (reset !== "") spans.push({ color: "dim", text: `  ${reset}` });
  }
  return spans;
}

/** CPU + MEM bar segments for the HUD (already-sampled stats in, spans out). */
export function sysSpans(stats: SysStats, cells: number): Span[][] {
  const groups: Span[][] = [];
  if (stats.cpuPercent !== undefined) {
    const color = levelColor(stats.cpuPercent);
    groups.push([
      { color: "muted", text: `${ICONS.cpu} ` },
      { color, text: bar(stats.cpuPercent, cells) },
      { color, text: ` ${Math.round(stats.cpuPercent)}%` },
    ]);
  }
  const memColor = levelColor(stats.memPercent);
  groups.push([
    { color: "muted", text: `${ICONS.mem} ` },
    { color: memColor, text: bar(stats.memPercent, cells) },
    {
      color: memColor,
      text: ` ${formatGib(stats.memUsedBytes)}/${formatGib(stats.memTotalBytes)}Gi`,
    },
  ]);
  return groups;
}

/** The warnings line: /fuckit bypass and/or ULTRACODE, or empty when neither is active. */
export function warningsRow(state: HudState): Span[] {
  const spans: Span[] = [];
  if (state.bypass === true) {
    spans.push({ color: "error", text: `${ICONS.warning} PERMISSIONS BYPASSED (/fuckit off)` });
  }
  if (state.ultracode === true) {
    if (spans.length > 0) spans.push({ color: "dim", text: "  " });
    spans.push({ color: "accent", text: `${ICONS.ultra} ULTRACODE` });
  }
  return spans;
}

/** One footer segment: spans plus whether width degradation may drop it. */
export interface Segment {
  spans: Span[];
  /** Sticky segments are never dropped (user-explicit: cost, cache, first provider bars). */
  sticky?: boolean;
}

function segmentWidth(segment: Segment): number {
  return segment.spans.reduce((acc, span) => acc + visibleWidth(span.text), 0);
}

function segmentsWidth(segments: readonly Segment[], sepWidth: number, pad: number): number {
  const content = segments.reduce((acc, segment) => acc + segmentWidth(segment) + pad, 0);
  return content + Math.max(0, segments.length - 1) * sepWidth;
}

/**
 * Width degradation: drop non-sticky segments right-to-left until the joined
 * line fits `columns`. Sticky segments always survive (a still-over-wide line
 * is finally truncated by the footer's clampLines guard).
 */
export function fitSegments(
  segments: readonly Segment[],
  columns: number,
  sepWidth: number,
  pad: number = 0,
): Segment[] {
  const kept = [...segments];
  while (kept.length > 0 && segmentsWidth(kept, sepWidth, pad) > columns) {
    let dropped = false;
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (kept[i]?.sticky !== true) {
        kept.splice(i, 1);
        dropped = true;
        break;
      }
    }
    if (!dropped) break;
  }
  return kept;
}

/** Join line-2 segments with soft ` · ` separators. */
function joinSoft(segments: readonly Segment[]): Span[] {
  const line: Span[] = [];
  segments.forEach((segment, i) => {
    if (i > 0) line.push({ ...SEP });
    line.push(...segment.spans);
  });
  return line;
}

/** Join line-1 segments as hard chip cells: `▏`-separated, each on CELL_BG. */
function joinCells(segments: readonly Segment[]): Span[] {
  const line: Span[] = [];
  segments.forEach((segment, i) => {
    if (i > 0) line.push({ ...CELL_SEP });
    line.push({ color: "text", text: " ", bg: CELL_BG });
    for (const span of segment.spans) line.push({ ...span, bg: CELL_BG });
    line.push({ color: "text", text: " ", bg: CELL_BG });
  });
  return line;
}

/** Line-1 hard cells, left → right in survival order (agents pill drops first). */
function buildCells(state: HudState): Segment[] {
  const cells: Segment[] = [];

  const model: Span[] = [];
  if (state.modelIcon !== undefined) model.push({ color: "accent", text: `${state.modelIcon} ` });
  model.push({ color: "accent", text: state.modelName });
  if (state.effort !== undefined) model.push({ color: "muted", text: ` ${state.effort}` });
  cells.push({ spans: model, sticky: true });

  if (state.contextPercent !== undefined) {
    const pct = Math.round(state.contextPercent);
    const window = state.contextWindow !== undefined ? ` ${formatTokens(state.contextWindow)}` : "";
    if (state.contextMeter === true) {
      // T-237 context-rot meter: a fill bar + threshold color instead of bare text.
      const thresholds = state.contextThresholds ?? DEFAULT_CONTEXT_THRESHOLDS;
      cells.push({
        spans: [
          { color: thresholdColor(pct, thresholds), text: `ctx ${bar(pct)} ${pct}%${window}` },
        ],
        sticky: true,
      });
    } else {
      cells.push({
        spans: [{ color: contextColor(pct), text: `ctx ${pct}%${window}` }],
        sticky: true,
      });
    }
  }

  if (state.usagePeak !== undefined) {
    // T-237 usage-limit pill: always-visible peak utilization for the provider juggle.
    const thresholds = state.usageThresholds ?? DEFAULT_USAGE_THRESHOLDS;
    cells.push({
      spans: [
        {
          color: thresholdColor(state.usagePeak, thresholds),
          text: `${ICONS.gauge} ${Math.round(state.usagePeak)}%`,
        },
      ],
      sticky: true,
    });
  }

  const tps = tpsText(state.tps, state.subagentTps);
  if (tps !== undefined) cells.push({ spans: [{ color: "dim", text: tps }] });

  if (state.follow !== undefined) {
    // T-237 follow-in-statusline: the file:line the agent is currently touching.
    cells.push({ spans: [{ color: "muted", text: `${ICONS.follow} ${state.follow}` }] });
  }

  if (state.branch !== undefined) {
    const spans: Span[] = [{ color: "text", text: `${ICONS.branch} ${state.branch}` }];
    if (state.unpushed !== undefined && state.unpushed > 0) {
      spans.push({ color: "warning", text: ` ↑${state.unpushed}` });
    }
    if (state.diff !== undefined && state.diff.files > 0) {
      spans.push({ color: "dim", text: `  ${state.diff.files}` });
      spans.push({ color: "success", text: ` +${state.diff.insertions}` });
      spans.push({ color: "error", text: ` -${state.diff.deletions}` });
    }
    cells.push({ spans });
  }

  cells.push({ spans: [{ color: "success", text: state.profile }] });
  if (state.activeAgent !== undefined) {
    cells.push({ spans: [{ color: "accent", text: `${ICONS.agent} ${state.activeAgent}` }] });
  }
  if (state.agentsPill !== undefined) {
    cells.push({ spans: [{ color: "warning", text: state.agentsPill }] });
  }
  return cells;
}

/** Line-2 soft segments, left → right in survival order (cwd drops first). */
function buildSoft(state: HudState, now: number, cells: number, compact: boolean): Segment[] {
  const soft: Segment[] = [];
  if (state.costUsd !== undefined) {
    const cost = `$${state.costUsd.toFixed(2)}${compact ? "" : " session"}`;
    soft.push({ spans: [{ color: "text", text: cost }], sticky: true });
  }
  if (state.cacheHitPercent !== undefined) {
    soft.push({
      spans: [{ color: "muted", text: `cache ${Math.round(state.cacheHitPercent)}%` }],
      sticky: true,
    });
  }
  if (state.tokensUp !== undefined || state.tokensDown !== undefined) {
    soft.push({
      spans: [
        {
          color: "muted",
          text: `↑${formatTokens(state.tokensUp ?? 0)} ↓${formatTokens(state.tokensDown ?? 0)}`,
        },
      ],
    });
  }
  if (state.lastTurnMs !== undefined) {
    // T-237 last-turn latency (wall-clock turn_start→turn_end).
    soft.push({
      spans: [{ color: "muted", text: `${ICONS.latency} ${formatLatency(state.lastTurnMs)}` }],
    });
  }
  if (state.egress !== undefined) {
    // T-237 egress ledger: distinct hosts touched this session; flag a first-seen host.
    const spans: Span[] = [{ color: "muted", text: `${ICONS.egress} ${state.egress.count}` }];
    if (state.egress.newHost !== undefined) {
      spans.push({ color: "warning", text: ` !${state.egress.newHost}` });
    }
    soft.push({ spans });
  }
  state.usage.forEach((u, i) => {
    soft.push({
      spans: providerRow(u.label, u.icon ?? "", u.usage, now, cells, compact),
      sticky: i === 0,
    });
  });
  if (state.sessionStartMs !== undefined) {
    soft.push({
      spans: [
        { color: "muted", text: `${ICONS.elapsed} ${formatElapsed(now - state.sessionStartMs)}` },
      ],
    });
  }
  if (state.sys !== undefined) {
    const spans: Span[] = [];
    sysSpans(state.sys, cells).forEach((group, i) => {
      if (i > 0) spans.push({ color: "dim", text: "  " });
      spans.push(...group);
    });
    soft.push({ spans });
  }
  if (state.tempo !== undefined) {
    soft.push({ spans: tempoSpans(state.tempo) });
  }
  if (state.goal !== undefined) {
    soft.push({ spans: [{ color: "borderAccent", text: ` ${state.goal}` }] });
  }
  if (state.dir !== undefined) soft.push({ spans: [{ color: "dim", text: state.dir }] });
  return soft;
}

/** Pure HUD renderer: state → lines of colored spans (no ANSI, no I/O). */
export function renderHud(state: HudState, now: number, columns: number): Span[][] {
  const cells = inlineBarCells(columns);

  const l1 = joinCells(fitSegments(buildCells(state), columns, 1, 2));

  let soft = fitSegments(buildSoft(state, now, cells, false), columns, 3);
  if (segmentsWidth(soft, 3, 0) > columns) {
    // sticky segments alone still overflow → re-render them in compact form
    soft = fitSegments(buildSoft(state, now, cells, true), columns, 3);
  }
  const l2 = joinSoft(soft);

  const lines: Span[][] = [l1, l2];
  const warn = warningsRow(state);
  if (warn.length > 0) lines.push(warn);
  return lines;
}

/** Apply theme colors to rendered span lines (chip bg when the style has one). */
export function paint(lines: Span[][], style: HudStyle): string[] {
  return lines.map((line) =>
    line
      .map((span) => {
        const painted = style.fg(span.color, span.text);
        return span.bg !== undefined && style.bg !== undefined
          ? style.bg(span.bg, painted)
          : painted;
      })
      .join(""),
  );
}

// ── host CPU/MEM sampling (node:os only, cached ~1s) ─────────────────────────

export interface CpuTimes {
  idle: number;
  total: number;
}

export interface SysStats {
  /** 0-100; sampled CPU busy delta (normalized 1-min load on first sample). */
  cpuPercent?: number;
  /** 0-100. */
  memPercent: number;
  memUsedBytes: number;
  memTotalBytes: number;
}

export interface SysReaders {
  cpu: () => CpuTimes;
  /** total + genuinely-available bytes (available excludes only truly-used memory). */
  mem: () => { total: number; available: number };
  load: () => { load1: number; cores: number };
}

export function readCpuTimes(): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

/**
 * macOS `vm_stat` → available bytes = (free + inactive + speculative + purgeable)
 * pages × page size. These are all reclaimable, unlike `os.freemem()` which
 * counts only truly-free pages and so reports ~99% used on cache-heavy macOS.
 * Returns 0 when the output can't be parsed (caller falls back).
 */
export function parseVmStatAvailable(out: string): number {
  const pageSize = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 0);
  if (pageSize <= 0) return 0;
  const pages = (label: string): number => {
    const match = new RegExp(`Pages ${label}:\\s+(\\d+)`).exec(out);
    return match?.[1] !== undefined ? Number(match[1]) : 0;
  };
  return (pages("free") + pages("inactive") + pages("speculative") + pages("purgeable")) * pageSize;
}

/** Linux `/proc/meminfo` → {total, available} bytes (MemAvailable, else MemFree). */
export function parseMeminfo(text: string): { total: number; available: number } | undefined {
  const kb = (label: string): number | undefined => {
    const match = new RegExp(`^${label}:\\s+(\\d+)\\s+kB`, "m").exec(text);
    return match?.[1] !== undefined ? Number(match[1]) * 1024 : undefined;
  };
  const total = kb("MemTotal");
  if (total === undefined) return undefined;
  return { total, available: kb("MemAvailable") ?? kb("MemFree") ?? 0 };
}

/**
 * Real host memory. `available` counts reclaimable memory (file cache / inactive
 * pages), so `used = total - available` reflects actual pressure. `os.freemem()`
 * excludes that on macOS/Linux and hugely overstates used; Windows' `freemem()`
 * already reports available physical memory, so it stays the fallback. One cheap
 * `vm_stat` subprocess on macOS, cached with the 1s sample; any error falls back.
 */
export function readMemory(): { total: number; available: number } {
  const total = totalmem();
  try {
    if (process.platform === "darwin") {
      const available = parseVmStatAvailable(
        execFileSync("vm_stat", [], { encoding: "utf8", timeout: 1_000 }),
      );
      if (available > 0) return { total, available: Math.min(total, available) };
    } else if (process.platform === "linux") {
      const parsed = parseMeminfo(readFileSync("/proc/meminfo", "utf8"));
      if (parsed !== undefined) {
        return { total: parsed.total, available: Math.min(parsed.total, parsed.available) };
      }
    }
    return { total, available: freemem() };
  } catch {
    return { total, available: freemem() };
  }
}

const defaultReaders: SysReaders = {
  cpu: readCpuTimes,
  mem: readMemory,
  load: () => ({ load1: loadavg()[0] ?? 0, cores: cpus().length }),
};

/** Busy CPU percentage between two cumulative samples (undefined when no time passed). */
export function cpuPercentBetween(prev: CpuTimes, next: CpuTimes): number | undefined {
  const total = next.total - prev.total;
  if (total <= 0) return undefined;
  const busy = total - (next.idle - prev.idle);
  return Math.min(100, Math.max(0, (busy / total) * 100));
}

const SYS_TTL_MS = 1_000;
let sysCache: { fetchedAt: number; stats: SysStats; sample: CpuTimes } | undefined;

/** Drop the cached sample (tests). */
export function clearSysCache(): void {
  sysCache = undefined;
}

/**
 * Host CPU/MEM stats, cached ~1s so the HUD visibly moves. CPU% is the busy
 * delta between the previous and current `os.cpus()` sample; the first sample
 * uses the normalized 1-minute load average. MEM uses real available memory
 * (one cached `vm_stat`/`/proc/meminfo` read; see readMemory).
 */
export function getSysStats(
  now: number = Date.now(),
  readers: SysReaders = defaultReaders,
): SysStats {
  const cached = sysCache;
  if (cached !== undefined && now - cached.fetchedAt < SYS_TTL_MS) return cached.stats;

  const sample = readers.cpu();
  let cpu: number | undefined;
  if (cached === undefined) {
    const { load1, cores } = readers.load();
    cpu = cores > 0 ? Math.min(100, Math.max(0, (load1 / cores) * 100)) : undefined;
  } else {
    cpu = cpuPercentBetween(cached.sample, sample);
  }
  const { total, available } = readers.mem();
  const memUsedBytes = Math.max(0, total - available);
  const stats: SysStats = {
    memUsedBytes,
    memTotalBytes: total,
    memPercent: total > 0 ? (memUsedBytes / total) * 100 : 0,
    ...(cpu !== undefined ? { cpuPercent: cpu } : {}),
  };
  sysCache = { fetchedAt: now, stats, sample };
  return stats;
}

// ── startup header (JardoPi wordmark) ───────────────────────────────────────

/** "JARDO" block-pixel rows, rendered in the theme's foreground colour. */
const JARDO_ROWS: readonly string[] = [
  "█████  ███  ████  ████   ███   ",
  "   ██ █   █ █   █ █   █ █   █  ",
  "   ██ █████ ████  █   █ █   █  ",
  "█  ██ █   █ █  █  █   █ █   █  ",
  " ███  █   █ █   █ ████   ███   ",
];

/** "PI" block-pixel rows, rendered in the theme accent to emphasise Pi. */
const PI_ROWS: readonly string[] = [
  "████  ███",
  "█   █  █ ",
  "████   █ ",
  "█      █ ",
  "█     ███",
];

const LOGO_WIDTH = 40;

/**
 * Build the JardoPi startup wordmark for `ctx.ui.setHeader`. "JARDO" renders in
 * the theme foreground, "PI" in the accent. Falls back to a compact single-line
 * mark when the terminal is narrower than the wordmark.
 */
export function renderLogo(theme: Theme, width: number): string[] {
  const subtitle = `${theme.fg("muted", "personal pi coding-agent")}${theme.fg("dim", `  ·  jardopi v${JARDOPI_VERSION} · pi v${VERSION}`)}`;
  if (width < LOGO_WIDTH) {
    return ["", `${theme.fg("text", "Jardo")}${theme.fg("accent", "Pi")}`, subtitle, ""];
  }
  const rows = JARDO_ROWS.map((jardo, i) => {
    const pi = PI_ROWS[i] ?? "";
    return `${theme.fg("text", jardo)}${theme.fg("accent", pi)}`;
  });
  return ["", ...rows, "", subtitle, ""];
}

// ── maple theme install + apply ─────────────────────────────────────────────

const themeAssetPath = fileURLToPath(new URL("./maple.json", import.meta.url));

const jardopiPackagePath = fileURLToPath(new URL("../../package.json", import.meta.url));

/**
 * Resolve jardopi's own version from the root `package.json` (source of truth).
 * Runs at module load, so a missing/unreadable/malformed file must not throw at
 * import time — any failure falls back to "0.0.0".
 */
function readJardopiVersion(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(jardopiPackagePath, "utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { version?: unknown }).version === "string"
    ) {
      return (parsed as { version: string }).version;
    }
  } catch {
    // fall through to the safe default
  }
  return "0.0.0";
}

const JARDOPI_VERSION = readJardopiVersion();

/**
 * Seed the user-editable maple theme copy at `~/.pi/agent/jardopi/themes/
 * maple.json` (T-116) — write-if-absent only, so a hand-edit there is
 * permanent. This is the authoritative source `installMapleTheme` copies out
 * from; the bundled asset (`themeAssetPath`) is only ever read here, once,
 * to seed a fresh install. Returns the seeded path.
 */
export function seedMapleTheme(): string {
  const target = join(stateDir("themes"), `${THEME_NAME}.json`);
  if (!existsSync(target)) writeFileSync(target, readFileSync(themeAssetPath, "utf8"));
  return target;
}

/**
 * Copy the jardopi-owned maple theme (seeded by `seedMapleTheme`) into Pi's
 * native custom-themes dir — a derived mirror, not authoritative (idempotent:
 * only writes when missing or stale against the jardopi copy). A user's edit
 * to the jardopi copy propagates here on the next call; a direct edit to the
 * Pi-native copy is overwritten back. Returns the installed path.
 */
export function installMapleTheme(themesDir: string = join(agentDir(), "themes")): string {
  const source = readFileSync(seedMapleTheme(), "utf8");
  mkdirSync(themesDir, { recursive: true });
  const target = join(themesDir, `${THEME_NAME}.json`);
  if (!existsSync(target) || readFileSync(target, "utf8") !== source) {
    writeFileSync(target, source);
  }
  return target;
}

function applyProfileTheme(ctx: ExtensionContext): void {
  const desired = readProfile(activeProfile(ctx.cwd))?.theme ?? THEME_NAME;
  if (ctx.ui.theme.name === desired) return;
  const result = ctx.ui.setTheme(desired);
  if (!result.success) {
    ctx.ui.notify(
      `jardopi-statusline: theme "${desired}" not applied (${result.error ?? "unknown error"})`,
      "warning",
    );
  }
}

// ── live state collection ───────────────────────────────────────────────────

function tildify(cwd: string): string {
  const home = homedir();
  if (cwd === home) return "~";
  return cwd.startsWith(home + sep) ? `~${cwd.slice(home.length)}` : cwd;
}

/** Latest `custom` entry data for a customType, or undefined. */
function latestCustomData(
  entries: readonly unknown[],
  customType: string,
): Record<string, unknown> | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== customType) continue;
    const data = record["data"];
    return typeof data === "object" && data !== null
      ? (data as Record<string, unknown>)
      : undefined;
  }
  return undefined;
}

/** /fuckit bypass state (T-066 `jardopi.fuckit` contract: `{ bypass }`). */
export function readFuckit(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "jardopi.fuckit")?.["bypass"] === true;
}

/** Ultracode mode (T-079 `jardopi.ultracode` contract: `{ on }`). */
export function readUltracode(entries: readonly unknown[]): boolean {
  return latestCustomData(entries, "jardopi.ultracode")?.["on"] === true;
}

/**
 * The agent the session is acting as (T-086 `jardopi.subagents.active` contract:
 * `{ name }`, written by jardopi-subagents on `/agents` "use"). Undefined when
 * unset — the HUD then shows no active-agent span. Once an agent is selected
 * (including the neutral `general`) it is surfaced (T-090).
 */
export function readActiveAgent(entries: readonly unknown[]): string | undefined {
  const name = latestCustomData(entries, "jardopi.subagents.active")?.["name"];
  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * A `jardopi.subagents.usage` heartbeat older than this (by its `at` stamp) is
 * treated as stale: the producer stopped beating (crash / abrupt exit) so its
 * agents are no longer live. Comfortably above the producer's ~2s heartbeat.
 */
export const SUBAGENT_STALE_MS = 30_000;
/**
 * Seconds the heartbeat's `tokensLast10s` counts over — pinned to that field's
 * contract name (jardopi-subagents/usage.ts: "tok/s = value / 10"). Divides the
 * window count into a true per-second rate. L1 forbids importing the producer's
 * own constant, so the contract is mirrored here.
 */
const SUBAGENT_TPS_WINDOW_SECONDS = 10;

/**
 * A heartbeat is stale when its `at` stamp is older than {@link SUBAGENT_STALE_MS}.
 * An absent/non-numeric `at` is unknown, not stale — we don't drop it (defensive
 * against a producer that hasn't stamped a timestamp).
 */
function heartbeatStale(data: Record<string, unknown>, now: number): boolean {
  const at = data["at"];
  return typeof at === "number" && now - at > SUBAGENT_STALE_MS;
}

/**
 * Subagent tokens/sec from the latest `jardopi.subagents.usage` heartbeat
 * (T-067 contract), converted from the heartbeat's ~10s window count. Undefined
 * when zero, missing, stale, or the latest entry is a completion record (no
 * live rate).
 */
export function readSubagentTps(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "jardopi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const tokens = data["tokensLast10s"];
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  const active = data["active"];
  if (typeof active === "number" && active <= 0) return undefined;
  return tokens / SUBAGENT_TPS_WINDOW_SECONDS;
}

/** Live subagent count from the latest (non-stale) usage heartbeat, or undefined when none. */
export function readSubagentActive(entries: readonly unknown[], now: number): number | undefined {
  const data = latestCustomData(entries, "jardopi.subagents.usage");
  if (data === undefined || heartbeatStale(data, now)) return undefined;
  const active = data["active"];
  return typeof active === "number" && active > 0 ? active : undefined;
}

/** Restore the current effort from the latest `thinking_level_change` entry. */
export function readThinkingLevel(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "thinking_level_change") continue;
    const level = record["thinkingLevel"];
    return typeof level === "string" ? level : undefined;
  }
  return undefined;
}

function readActiveGoal(entries: readonly unknown[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "custom" || record["customType"] !== "jardopi.goal") continue;
    const data = record["data"];
    if (typeof data === "object" && data !== null && "goal" in data) {
      const goal = (data as { goal: unknown }).goal;
      if (typeof goal === "object" && goal !== null && "text" in goal) {
        return String((goal as { text: unknown }).text);
      }
    }
    return undefined;
  }
  return undefined;
}

async function gitStatus(
  pi: ExtensionAPI,
  cwd: string,
): Promise<{ branch?: string; unpushed?: number }> {
  try {
    const branchResult = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
      timeout: 2000,
    });
    if (branchResult.code !== 0) return {};
    const branch = branchResult.stdout.trim();
    const countResult = await pi.exec("git", ["-C", cwd, "rev-list", "--count", "@{u}..HEAD"], {
      timeout: 2000,
    });
    const unpushed =
      countResult.code === 0 ? Number.parseInt(countResult.stdout.trim(), 10) : Number.NaN;
    return Number.isNaN(unpushed) ? { branch } : { branch, unpushed };
  } catch {
    return {};
  }
}

/** Parse `git diff --shortstat` output. Undefined when there are no changes. */
export function parseShortstat(out: string): DiffStat | undefined {
  const files = /(\d+) files? changed/.exec(out);
  if (files === null) return undefined;
  const insertions = /(\d+) insertions?\(\+\)/.exec(out);
  const deletions = /(\d+) deletions?\(-\)/.exec(out);
  return {
    files: Number.parseInt(files[1] ?? "0", 10),
    insertions: insertions !== null ? Number.parseInt(insertions[1] ?? "0", 10) : 0,
    deletions: deletions !== null ? Number.parseInt(deletions[1] ?? "0", 10) : 0,
  };
}

const DIFF_TTL_MS = 5_000;
let diffCache: { fetchedAt: number; cwd: string; diff: DiffStat | undefined } | undefined;

/** Drop the cached diff (tests). */
export function clearDiffCache(): void {
  diffCache = undefined;
}

async function gitDiffStat(
  pi: ExtensionAPI,
  cwd: string,
  now: number,
): Promise<DiffStat | undefined> {
  const cached = diffCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < DIFF_TTL_MS) {
    return cached.diff;
  }
  let diff: DiffStat | undefined;
  try {
    const result = await pi.exec("git", ["-C", cwd, "diff", "--shortstat", "HEAD"], {
      timeout: 2000,
    });
    diff = result.code === 0 ? parseShortstat(result.stdout) : undefined;
  } catch {
    diff = undefined;
  }
  diffCache = { fetchedAt: now, cwd, diff };
  return diff;
}

interface LiveInputs {
  now: number;
  effort?: string;
  liveTps?: number;
  tempo?: HudTempo;
  /** Resolved T-237 segment toggles + thresholds for the active profile. */
  settings: StatuslineSettings;
  /** Last-turn latency (T-237), ms — set at turn_end, undefined before the first turn. */
  lastTurnMs?: number;
}

async function buildState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  live: LiveInputs,
): Promise<HudState> {
  const modelName = typeof ctx.model?.name === "string" ? ctx.model.name : "model";

  const usage: Array<{ label: string; icon: string; usage: ProviderUsage }> = [];
  for (const provider of PROVIDERS) {
    const providerUsage = await getUsage(provider.id);
    if (providerUsage !== undefined) {
      usage.push({ label: provider.label, icon: provider.icon, usage: providerUsage });
    }
  }

  const git = await gitStatus(pi, ctx.cwd);
  const diff = await gitDiffStat(pi, ctx.cwd, live.now);
  const entries = ctx.sessionManager.getEntries();
  const totals = sessionTotals(entries);
  const isOAuth = (provider: string, modelId: string): boolean => {
    const model = ctx.modelRegistry.find(provider, modelId);
    return model !== undefined && ctx.modelRegistry.isUsingOAuth(model);
  };
  const costUsd = sessionCost(entries, isOAuth);
  const goal = readActiveGoal(entries);
  const activeAgent = readActiveAgent(entries);
  const subagentTps = readSubagentTps(entries, live.now);
  const contextUsage = ctx.getContextUsage();
  const contextPercent =
    contextUsage !== undefined && contextUsage.percent !== null ? contextUsage.percent : undefined;
  const contextWindow =
    contextUsage !== undefined && contextUsage.contextWindow > 0
      ? contextUsage.contextWindow
      : undefined;
  const modelIcon = PROVIDERS.find((p) => p.id === ctx.model?.provider)?.icon;
  // Cache-hit rate (T-194) = cached reads / all input-side tokens (uncached
  // input + cache reads + cache writes) — the shared core helper.
  const cacheHitPct = cacheHitPercent(totals);
  const headerTimestamp = ctx.sessionManager.getHeader()?.timestamp;
  const sessionStartMs = headerTimestamp !== undefined ? Date.parse(headerTimestamp) : Number.NaN;

  // T-237: peak utilization for the always-visible usage-limit pill (from the
  // already-fetched `usage` array — no extra network).
  const peak = live.settings.usageLimit ? usagePeak(usage) : undefined;

  return {
    modelName,
    profile: activeProfile(ctx.cwd),
    dir: tildify(ctx.cwd),
    usage,
    sys: getSysStats(live.now),
    ...(live.effort !== undefined ? { effort: live.effort } : {}),
    ...(live.liveTps !== undefined ? { tps: live.liveTps } : {}),
    ...(subagentTps !== undefined ? { subagentTps } : {}),
    ...(contextPercent !== undefined ? { contextPercent } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(modelIcon !== undefined && modelIcon !== "" ? { modelIcon } : {}),
    // HUD ↑/↓ are CUMULATIVE SESSION TOTALS, not this-turn deltas: ↑ = session
    // input INCLUDING cached reads (cached-input tokens were still consumed as
    // input, D3-4 — only cacheWrite is billed separately), ↓ = session output.
    // See the HUD legend in this extension's README. Math intentionally unchanged.
    ...(totals !== undefined
      ? { tokensUp: totals.input + totals.cacheRead, tokensDown: totals.output }
      : {}),
    ...(cacheHitPct !== undefined ? { cacheHitPercent: cacheHitPct } : {}),
    ...(live.tempo !== undefined ? { tempo: live.tempo } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(git.branch !== undefined ? { branch: git.branch } : {}),
    ...(git.unpushed !== undefined ? { unpushed: git.unpushed } : {}),
    ...(diff !== undefined ? { diff } : {}),
    ...(Number.isNaN(sessionStartMs) ? {} : { sessionStartMs }),
    ...(readFuckit(entries) ? { bypass: true } : {}),
    ...(readUltracode(entries) ? { ultracode: true } : {}),
    ...(goal !== undefined ? { goal } : {}),
    ...(activeAgent !== undefined ? { activeAgent } : {}),
    // T-237 segments (profile-gated). follow + egress are injected live at render
    // time (they change on tool events between refreshes); these are the fields
    // that only change on a refresh boundary.
    ...(live.settings.latency && live.lastTurnMs !== undefined
      ? { lastTurnMs: live.lastTurnMs }
      : {}),
    ...(peak !== undefined
      ? { usagePeak: peak, usageThresholds: live.settings.usageThresholds }
      : {}),
    ...(live.settings.contextMeter
      ? { contextMeter: true, contextThresholds: live.settings.contextThresholds }
      : {}),
  };
}

// ── working indicator (T-137) ───────────────────────────────────────────────

/**
 * Amber pulse for `ctx.ui.setWorkingIndicator`: one NF glyph stepped through
 * theme tokens (frames are rendered verbatim, so they may carry ANSI — Pi's
 * types.d.ts: "Custom frames are rendered as provided, so extensions must add
 * their own colors"). Under maple these tokens are the warm dim→amber ramp.
 */
export const WORKING_FRAME_TOKENS: readonly ThemeColor[] = [
  "dim",
  "muted",
  "warning",
  "accent",
  "warning",
  "muted",
];
const WORKING_INTERVAL_MS = 140;

const TOOL_VERBS: Record<string, string> = {
  read: "Reading",
  write: "Writing",
  edit: "Editing",
  bash: "Running",
  grep: "Searching",
  find: "Finding",
  fetch: "Fetching",
};

/**
 * Working-indicator label for a running tool: `Reading manager.ts`.
 *
 * Only ever surfaces a filename (the path's basename) — never a raw arg value
 * such as a command string, which can carry secrets (connection strings, tokens,
 * passwords) into the live footer. Command-bearing tools (bash) show just the
 * verb; a filesystem basename is not a credential vector.
 */
export function toolLabel(toolName: string, args: unknown): string {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const verb = TOOL_VERBS[toolName.toLowerCase()] ?? toolName;
  const path = record["path"] ?? record["file_path"];
  if (typeof path === "string" && path !== "") return `${verb} ${basename(path)}`;
  return verb;
}

// ── T-237 enhancement segments (config + data collection) ────────────────────

/** Resolved statusline segment toggles + thresholds for the active profile (T-237). */
export interface StatuslineSettings {
  /** Show the last-turn latency segment. */
  latency: boolean;
  /** Show the always-visible usage-limit peak pill. */
  usageLimit: boolean;
  /** Render the context cell as a fill meter (bar) rather than bare `ctx N%`. */
  contextMeter: boolean;
  /** Show the file:line the agent is currently touching (Zed follow). */
  follow: boolean;
  /** Show the egress ledger (distinct hosts touched this session). */
  egress: boolean;
  /** Warn/critical thresholds for the usage-limit pill. */
  usageThresholds: Thresholds;
  /** Warn/critical thresholds for the context meter. */
  contextThresholds: Thresholds;
}

/** All T-237 segments off, thresholds at their defaults — the pre-config baseline. */
export function defaultStatuslineSettings(): StatuslineSettings {
  return {
    latency: false,
    usageLimit: false,
    contextMeter: false,
    follow: false,
    egress: false,
    usageThresholds: DEFAULT_USAGE_THRESHOLDS,
    contextThresholds: DEFAULT_CONTEXT_THRESHOLDS,
  };
}

/** Read a `{ warn, critical }` pair defensively, falling back per-field (T-237). */
function readThresholds(raw: unknown, fallback: Thresholds): Thresholds {
  if (typeof raw !== "object" || raw === null) return fallback;
  const rec = raw as Record<string, unknown>;
  return {
    warn: typeof rec["warn"] === "number" ? rec["warn"] : fallback.warn,
    critical: typeof rec["critical"] === "number" ? rec["critical"] : fallback.critical,
  };
}

/**
 * Resolve the T-237 segment toggles + thresholds from a profile's `statusline`
 * sub-object. Read defensively: these keys are not (yet) in the core Profile
 * schema, so an absent or malformed value leaves a segment off / a threshold at
 * its default. Each segment is thus individually profile-toggleable.
 */
export function readStatuslineSettings(statusline: unknown): StatuslineSettings {
  const rec =
    typeof statusline === "object" && statusline !== null
      ? (statusline as Record<string, unknown>)
      : {};
  const thresholds =
    typeof rec["thresholds"] === "object" && rec["thresholds"] !== null
      ? (rec["thresholds"] as Record<string, unknown>)
      : {};
  return {
    latency: rec["latency"] === true,
    usageLimit: rec["usageLimit"] === true,
    contextMeter: rec["contextMeter"] === true,
    follow: rec["follow"] === true,
    egress: rec["egress"] === true,
    usageThresholds: readThresholds(thresholds["usage"], DEFAULT_USAGE_THRESHOLDS),
    contextThresholds: readThresholds(thresholds["context"], DEFAULT_CONTEXT_THRESHOLDS),
  };
}

/** Max utilization across every authed provider's windows, or undefined when none (T-237). */
export function usagePeak(usage: ReadonlyArray<{ usage: ProviderUsage }>): number | undefined {
  let peak: number | undefined;
  for (const entry of usage) {
    for (const window of [entry.usage.fiveHour, entry.usage.sevenDay]) {
      if (window !== undefined && (peak === undefined || window.utilization > peak)) {
        peak = window.utilization;
      }
    }
  }
  return peak;
}

/** URLs anywhere in a text arg — capture the authority (scheme-stripped) only. */
const URL_IN_TEXT = /\bhttps?:\/\/([^\s/"'`|<>]+)/gi;

/** Hostname from a URL authority: drop any `user:pass@` and `:port`, lowercased. */
function hostFromAuthority(authority: string): string | undefined {
  const afterAt = authority.includes("@")
    ? authority.slice(authority.lastIndexOf("@") + 1)
    : authority;
  const host = afterAt.split(":")[0]?.trim().toLowerCase();
  return host !== undefined && host !== "" ? host : undefined;
}

/**
 * Distinct egress hosts referenced by a tool call (T-237): scans a `url` arg and
 * any `command`/`cmd` string for `http(s)://host` authorities and returns just
 * the hostnames. Only the host is ever surfaced — never the path, query, or
 * userinfo — so a token embedded in a URL never reaches the footer (the same
 * secret-safety posture as {@link toolLabel}).
 */
export function extractHosts(args: unknown): string[] {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const hosts = new Set<string>();
  const scan = (text: string): void => {
    for (const match of text.matchAll(URL_IN_TEXT)) {
      const host = hostFromAuthority(match[1] ?? "");
      if (host !== undefined) hosts.add(host);
    }
  };
  const url = record["url"];
  if (typeof url === "string") {
    if (/^https?:\/\//i.test(url)) scan(url);
    else {
      // a fetch tool handed a bare `example.com/...` without a scheme
      const host = hostFromAuthority(url.split(/[/?#]/)[0] ?? "");
      if (host !== undefined && host.includes(".")) hosts.add(host);
    }
  }
  for (const key of ["command", "cmd"]) {
    const value = record[key];
    if (typeof value === "string") scan(value);
  }
  return [...hosts];
}

/** First positive line-ish number among common tool args (Read `offset`, edit start line). */
function firstLineNumber(record: Record<string, unknown>): number | undefined {
  for (const key of ["line", "start_line", "startLine", "lineNumber", "offset"]) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.floor(value);
  }
  return undefined;
}

/**
 * The `basename[:line]` a file-bearing tool call is touching (T-237 follow mode),
 * or undefined for a tool with no file arg. Only the basename is surfaced — never
 * the full path or any command value — matching {@link toolLabel}'s secret-safety.
 */
export function extractFollow(args: unknown): string | undefined {
  const record = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const path = record["path"] ?? record["file_path"];
  if (typeof path !== "string" || path === "") return undefined;
  const name = basename(path);
  const line = firstLineNumber(record);
  return line !== undefined ? `${name}:${line}` : name;
}

// ── extension wiring ────────────────────────────────────────────────────────

const REFRESH_INTERVAL_MS = 1_000;
const TPS_THROTTLE_MS = 250;

/** How long the last live tok/s stays visible after streaming stops (T-170). */
export const TPS_HOLD_MS = 10_000;

/**
 * Keeps the last live tok/s on screen for {@link TPS_HOLD_MS} after the final
 * sample, so the segment doesn't vanish the instant streaming stops (T-170 —
 * before this it flashed up during streaming and dropped the moment the tracker
 * idled). Feed it the tracker's current rate (undefined when idle): it echoes a
 * live rate (and remembers it + when it was seen), then replays that last rate
 * until the hold window lapses, then returns undefined so the segment drops.
 * Time is injected — tests never sleep.
 */
export interface TpsHold {
  value(liveRate: number | undefined, now: number): number | undefined;
}

export function createTpsHold(holdMs: number = TPS_HOLD_MS): TpsHold {
  let lastTps: number | undefined;
  let lastSeenAt = 0;
  return {
    value(liveRate: number | undefined, now: number): number | undefined {
      if (liveRate !== undefined) {
        lastTps = liveRate;
        lastSeenAt = now;
        return liveRate;
      }
      if (lastTps !== undefined && now - lastSeenAt <= holdMs) return lastTps;
      lastTps = undefined;
      return undefined;
    },
  };
}

// ── tempo cap cache (T-192, L3) ──────────────────────────────────────────────

function tempoCachePath(): string {
  return join(stateDir("."), "tempo-cache.json");
}

const TEMPO_CACHE_SCHEMA = Type.Record(Type.String(), Type.Unknown());

/** Load learned per-model tok/s caps from jardopi/tempo-cache.json (best-effort). */
export function loadTempoCache(): Map<string, number> {
  const caps = new Map<string, number>();
  const parsed = readJsonState(tempoCachePath(), TEMPO_CACHE_SCHEMA, {});
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) caps.set(key, value);
  }
  return caps;
}

/** Persist learned caps atomically (temp + rename under a lock), best-effort. */
function saveTempoCache(caps: Map<string, number>): void {
  try {
    writeJsonState(tempoCachePath(), Object.fromEntries(caps));
  } catch {
    // a cache write failure must never break the HUD
  }
}

/** Cumulative output-token count from a (possibly streaming) assistant message. */
function messageOutput(message: unknown): number | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const usage = (message as Record<string, unknown>)["usage"];
  if (typeof usage !== "object" || usage === null) return undefined;
  const output = (usage as Record<string, unknown>)["output"];
  return typeof output === "number" ? output : undefined;
}

export default function (pi: ExtensionAPI): void {
  let state: HudState | undefined;
  let requestRender: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let effort: string | undefined;
  let liveTps: number | undefined;
  let lastTpsAt = 0;
  const tpsTracker = createTpsTracker();
  // T-170: hold the last computed tok/s for TPS_HOLD_MS after streaming stops,
  // so the segment lingers instead of vanishing the instant the tracker idles.
  const tpsHold = createTpsHold();
  // T-192: the tempo ledger (TTFT + gated gen-speed), off unless the active
  // profile enables it. `learnedCaps` supplements the static per-model cap map
  // from stall-free non-tool turns, persisted to jardopi/tempo-cache.json (L3).
  const tempo = new TempoLedger();
  let tempoEnabled = false;
  const learnedCaps = new Map<string, number>();
  const capFor = (id: string): number | undefined => {
    const learned = learnedCaps.get(id);
    const stat = modelTpsCap(id);
    if (learned === undefined) return stat;
    return stat === undefined ? learned : Math.max(stat, learned);
  };
  const readTempo = (ctx: ExtensionContext): HudTempo | undefined => {
    if (!tempoEnabled) return undefined;
    const reading = tempo.tps(ctx.model?.id ?? "", capFor);
    if (reading.ttftMs === undefined && reading.tps === undefined) return undefined;
    return {
      tps: reading.tps ?? TPS_NONE,
      ...(reading.ttftMs !== undefined ? { ttftMs: reading.ttftMs } : {}),
    };
  };
  const learnFromTurn = (ctx: ExtensionContext): void => {
    if (!tempoEnabled) return;
    const modelId = ctx.model?.id ?? "";
    const reading = tempo.tps(modelId, capFor);
    if (!reading.learnable || reading.tps === undefined || modelId === "") return;
    if (reading.tps > (learnedCaps.get(modelId) ?? 0)) {
      learnedCaps.set(modelId, reading.tps);
      saveTempoCache(learnedCaps);
    }
  };
  // working indicator (T-137): the live ctx (for entries + ui between events),
  // the running tool's label, when work started, and the last message pushed.
  let liveCtx: ExtensionContext | undefined;
  let currentTool: string | undefined;
  let workStartedAt: number | undefined;
  let lastWorking: string | undefined;
  // T-237 enhancement segments. `settings` is resolved from the active profile on
  // session_start; the rest are live trackers fed by turn/tool events. follow +
  // egress are read at render time (they change on tool events between refreshes).
  let settings: StatuslineSettings = defaultStatuslineSettings();
  let turnStartMs: number | undefined; // wall clock at turn_start (latency)
  let lastTurnMs: number | undefined; // last completed turn's latency
  let currentFollow: string | undefined; // basename[:line] the agent last touched
  const egressHosts = new Set<string>(); // distinct hosts touched this session
  let lastEgressHost: string | undefined; // first newly-seen host of the latest call (the one to flag)
  let lastEgressNew = false; // did the latest call introduce a new host?

  /**
   * Push the live working message: the running tool ("Reading manager.ts"),
   * else "N agents live" (subagent heartbeat), plus elapsed seconds; restores
   * Pi's default message when neither applies. Deduped so the 1s tick doesn't
   * spam identical setWorkingMessage calls.
   */
  const updateWorking = (now: number): void => {
    const ctx = liveCtx;
    if (ctx === undefined) return;
    let label = currentTool;
    if (label === undefined) {
      const active = readSubagentActive(ctx.sessionManager.getEntries(), now);
      if (active !== undefined) label = `${active} agent${active === 1 ? "" : "s"} live`;
    }
    if (label === undefined) {
      if (lastWorking !== undefined) {
        lastWorking = undefined;
        ctx.ui.setWorkingMessage();
      }
      return;
    }
    const message =
      workStartedAt !== undefined
        ? `${label} · ${Math.max(0, Math.floor((now - workStartedAt) / 1000))}s`
        : label;
    if (message !== lastWorking) {
      lastWorking = message;
      ctx.ui.setWorkingMessage(message);
    }
  };

  /** Write the (live-or-held) rate into `next` (deleting a decayed one) and mirror it in `liveTps`. */
  const applyTps = (next: HudState, now: number): void => {
    liveTps = tpsHold.value(tpsTracker.rate(now), now);
    if (liveTps === undefined) delete next.tps;
    else next.tps = liveTps;
  };

  /**
   * T-237 follow + egress overlay, read from the live module trackers at render
   * time (like the subagents pill) so they update the instant a tool event fires,
   * not only on the next refresh boundary. O(1) — kept cheap for the hot render.
   */
  const liveSegments = (): Partial<HudState> => {
    const overlay: Partial<HudState> = {};
    if (settings.follow && currentFollow !== undefined) overlay.follow = currentFollow;
    if (settings.egress && egressHosts.size > 0) {
      overlay.egress = {
        count: egressHosts.size,
        ...(lastEgressNew && lastEgressHost !== undefined ? { newHost: lastEgressHost } : {}),
      };
    }
    return overlay;
  };

  const footerFactory: FooterFactory = (tui, theme, footerData) => {
    requestRender = (): void => {
      tui.requestRender();
    };
    return {
      render(width: number): string[] {
        if (state === undefined) return [];
        // the subagents pill is live footer data (ctx.ui.setStatus), read per render
        const pill = footerData.getExtensionStatuses().get("subagents");
        const hud: HudState = {
          ...state,
          ...(pill !== undefined ? { agentsPill: pill } : {}),
          ...liveSegments(),
        };
        return clampLines(paint(renderHud(hud, Date.now(), width), theme), width);
      },
      invalidate(): void {
        // nothing cached between renders; theme is resolved live
      },
    };
  };

  const refresh = async (ctx: ExtensionContext): Promise<void> => {
    const now = Date.now();
    // Re-derive through the hold so a refresh (turn_end, model_select) carries
    // the held rate rather than dropping it (T-170).
    liveTps = tpsHold.value(tpsTracker.rate(now), now);
    const tempoReading = readTempo(ctx);
    state = await buildState(pi, ctx, {
      now,
      settings,
      ...(effort !== undefined ? { effort } : {}),
      ...(liveTps !== undefined ? { liveTps } : {}),
      ...(tempoReading !== undefined ? { tempo: tempoReading } : {}),
      ...(lastTurnMs !== undefined ? { lastTurnMs } : {}),
    });
    requestRender?.();
  };

  // Lightweight tick: re-sample host stats (1s TTL), decay a stale tok/s, and
  // advance the clock / reset countdowns via a fresh render. Never touches git/usage.
  const tick = (): void => {
    if (state !== undefined) {
      const next: HudState = { ...state, sys: getSysStats() };
      applyTps(next, Date.now());
      state = next;
    }
    updateWorking(Date.now()); // advance the "· Ns" elapsed suffix
    requestRender?.();
  };

  const stopTimer = (): void => {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    try {
      seedMapleTheme();
      installMapleTheme();
    } catch (error) {
      ctx.ui.notify(
        `jardopi-statusline: maple theme install failed (${error instanceof Error ? error.message : String(error)})`,
        "warning",
      );
    }
    applyProfileTheme(ctx);
    // T-192/T-237: the tempo ledger and the enhancement-pack segments are opt-in
    // via the profile's `statusline` block (no new slash command).
    const profileStatusline = readProfile(activeProfile(ctx.cwd))?.statusline;
    tempoEnabled = profileStatusline?.tempo === true;
    settings = readStatuslineSettings(profileStatusline);
    if (tempoEnabled && learnedCaps.size === 0) {
      for (const [id, cap] of loadTempoCache()) learnedCaps.set(id, cap);
    }
    liveCtx = ctx;
    // T-137: amber pulse — frames carry ANSI from the (just-applied) theme's
    // tokens; a later theme switch keeps these colors until the next session.
    ctx.ui.setWorkingIndicator({
      frames: WORKING_FRAME_TOKENS.map((token) => ctx.ui.theme.fg(token, ICONS.working)),
      intervalMs: WORKING_INTERVAL_MS,
    });
    effort = readThinkingLevel(ctx.sessionManager.getEntries()) ?? effort;
    ctx.ui.setHeader((_tui, theme) => ({
      render: (width: number): string[] => renderLogo(theme, width),
      invalidate(): void {},
    }));
    ctx.ui.setFooter(footerFactory);
    await refresh(ctx);
    stopTimer();
    timer = setInterval(tick, REFRESH_INTERVAL_MS);
  });

  pi.on("session_shutdown", (_event, _ctx) => {
    stopTimer();
    liveCtx = undefined;
  });

  pi.on("agent_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    workStartedAt = Date.now();
    updateWorking(Date.now());
  });

  // T-192 tempo state machine: turn_start clears the ledger, message_start
  // resets the stall clock, message_end folds the message's tokens in. T-237
  // latency also anchors here (independent of the opt-in tempo ledger).
  pi.on("turn_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    turnStartMs = Date.now(); // T-237 latency anchor
    if (tempoEnabled) tempo.turnStart(performance.now());
  });

  pi.on("message_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || !tempoEnabled) return;
    tempo.messageStart(performance.now());
  });

  pi.on("message_end", (_event, ctx) => {
    if (ctx.mode !== "tui" || !tempoEnabled) return;
    tempo.messageEnd(performance.now());
  });

  pi.on("tool_execution_start", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    if (tempoEnabled) tempo.markToolCall(); // clamp this turn's rate, never learn from it
    currentTool = toolLabel(event.toolName, event.args);
    // T-237 follow: the basename[:line] the agent is touching (last file wins).
    const follow = extractFollow(event.args);
    if (follow !== undefined) currentFollow = follow;
    // T-237 egress ledger: record any host(s) this call touches, flagging the
    // FIRST newly-seen one (the first host not already in the ledger) — not
    // whichever host the call happened to list last, which may already be seen.
    let firstNewHost: string | undefined;
    for (const host of extractHosts(event.args)) {
      if (firstNewHost === undefined && !egressHosts.has(host)) firstNewHost = host;
      egressHosts.add(host);
    }
    lastEgressNew = firstNewHost !== undefined;
    if (firstNewHost !== undefined) lastEgressHost = firstNewHost;
    if (workStartedAt === undefined) workStartedAt = Date.now();
    updateWorking(Date.now());
    // follow/egress are render-time overlays — nudge a re-render so they appear now.
    requestRender?.();
  });

  pi.on("tool_execution_end", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    currentTool = undefined;
    updateWorking(Date.now());
  });

  pi.on("turn_end", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    // T-237: fold this turn's wall-clock latency (turn_start→now); refresh (below)
    // rebuilds state so the latency segment picks it up.
    if (turnStartMs !== undefined) {
      lastTurnMs = Date.now() - turnStartMs;
      turnStartMs = undefined;
    }
    // Clear the sample window so the next turn starts fresh; the tps *display*
    // is held for TPS_HOLD_MS via tpsHold (refresh re-derives liveTps), so the
    // rate lingers past turn end instead of vanishing on the spot (T-170).
    tpsTracker.reset();
    // T-192: fold the final samples into a learned cap (stall-free non-tool
    // turns only), then the next turn_start clears the ledger for a fresh TTFT.
    learnFromTurn(ctx);
    // T-137 reset: drop the tool label + clock and restore Pi's default
    // message unconditionally (a still-live subagent count returns on the
    // next tick — the reset is what "turn end" means for the indicator).
    currentTool = undefined;
    workStartedAt = undefined;
    if (lastWorking !== undefined) {
      lastWorking = undefined;
      ctx.ui.setWorkingMessage();
    }
    await refresh(ctx);
  });

  pi.on("model_select", async (_event, ctx) => {
    if (ctx.mode === "tui") await refresh(ctx);
  });

  pi.on("thinking_level_select", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    effort = event.level;
    if (state !== undefined) {
      state = { ...state, effort: event.level };
      requestRender?.();
    }
  });

  pi.on("message_update", (event, ctx) => {
    if (ctx.mode !== "tui" || state === undefined) return;
    const now = Date.now();
    tpsTracker.sample(event.message, now); // sample every update; renders stay throttled
    if (tempoEnabled) {
      const output = messageOutput(event.message);
      if (output !== undefined) tempo.messageUpdate(output, performance.now());
    }
    if (now - lastTpsAt < TPS_THROTTLE_MS) return;
    lastTpsAt = now;
    const subagentTps = readSubagentTps(ctx.sessionManager.getEntries(), now);
    const tempoReading = readTempo(ctx);
    const next: HudState = {
      ...state,
      ...(subagentTps !== undefined ? { subagentTps } : {}),
      ...(tempoReading !== undefined ? { tempo: tempoReading } : {}),
    };
    applyTps(next, now);
    state = next;
    requestRender?.();
  });
}
