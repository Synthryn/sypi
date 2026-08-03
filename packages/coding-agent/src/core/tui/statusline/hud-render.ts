import {
  contextFillLevel,
  createSegmentBar,
  fillMeter,
  rule,
  visibleWidth,
  type ExtensionUIContext,
  type Theme,
  type ThemeColor,
} from "../../../extension-api.ts";
import { TPS_NONE } from "./tempo.ts";
import {
  blockedFor,
  DEFAULT_USAGE_FRESHNESS_MS,
  DEFAULT_USAGE_THRESHOLDS,
  nextReset,
  readingStale,
  thresholdColor,
  usagePeak,
  windowExpired,
  type Thresholds,
  type UsageReading,
  type UsageWindowCell,
} from "./usage.ts";

export type FooterFactory = NonNullable<Parameters<ExtensionUIContext["setFooter"]>[0]>;
/** A background token name (`ThemeBg` is not re-exported, so derive it from Theme.bg). */
type ThemeBgToken = Parameters<Theme["bg"]>[0];
/**
 * The host theme slice the pure renderer needs (fake-able in tests). `bg`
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

/**
 * Nerd Font glyphs (single-unit BMP private-use codepoints — the user runs an
 * NF-patched terminal). Kept as named constants; exported so tests reference
 * them by name instead of magic characters.
 */
export const ICONS = {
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
  // enhancement pack (FontAwesome private-use glyphs; NF-patched terminal).
  latency: "\u{f1da}", // fa history - last-turn latency
  gauge: "\u{f012}", // fa signal - usage-limit peak pill
  follow: "\u{f05b}", // fa crosshairs - file:line the agent is touching
  egress: "\u{f0ac}", // fa globe - egress-ledger host count
} as const;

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

/** egress-ledger reading: distinct-host count + the freshly-seen host to flag. */
export interface EgressReading {
  /** Distinct hosts touched this session. */
  count: number;
  /** The most-recently-touched host, present ONLY when it was first-seen (flag it). */
  newHost?: string;
}

/** tempo reading for the HUD: TTFT (ms) + gated gen-speed (`—` when unavailable). */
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
  /** tempo ledger (TTFT + gated gen-speed), shown only when the profile enables it. */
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
  /** The agent the session is acting as (sypi.subagents.active); omitted for the neutral default. */
  activeAgent?: string;
  /** The subagents footer pill set via ctx.ui.setStatus (read off FooterDataProvider). */
  agentsPill?: string;
  /** One ledger reading per provider that has something to say. */
  usage: UsageReading[];
  /** /fuckit permission bypass is active. */
  bypass?: boolean;
  /** Ultracode mode is active. */
  ultracode?: boolean;
  /** last-turn latency (wall-clock turn_start→turn_end), in ms. */
  lastTurnMs?: number;
  /** show the usage-limit peak pill; the peak itself derives from `usage`. */
  usageLimit?: boolean;
  /** warn/critical thresholds for the usage segments (profile-driven). */
  usageThresholds?: Thresholds;
  /** Age past which a reading renders as stale rather than as current. */
  usageFreshnessMs?: number;
  /** render the context cell as a fill meter (bar) rather than bare `ctx N%`. */
  contextMeter?: boolean;
  /** warn/critical thresholds for the context meter (profile-driven). */
  contextThresholds?: Thresholds;
  /** follow-in-statusline: the `basename[:line]` the agent is currently touching. */
  follow?: string;
  /** egress ledger: distinct hosts touched this session, first-seen flagged. */
  egress?: EgressReading;
  /** Plan (read-only) mode is active (mutating tools are denied). */
  planMode?: boolean;
  /** A Convention-A board is open above the footer → render a separator rule. */
  overlayOpen?: boolean;
  /** Profile-ordered segment ids (whitelist; absent = built-in order). */
  order?: readonly string[];
}

// ── pure rendering ──────────────────────────────────────────────────────────

/** A `cells`-wide utilization bar (default 5 cells) — the core ▓░ fill meter. */
export function bar(utilization: number, cells: number = 5): string {
  return fillMeter(utilization / 100, cells);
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

/** Theme token for the context-window fill, via the shared `contextFillLevel` helper. */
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

/** Matches the shared core zones so the meter's color matches the bare
 *  `ctx N%` cell until a profile overrides them. */
export const DEFAULT_CONTEXT_THRESHOLDS: Thresholds = { warn: 70, critical: 90 };

/** Reset countdown with a spaced reset icon: `<icon> 2h04` / `<icon> 40m` / `<icon> now`. */
export function formatReset(resetsAt: number | undefined, now: number): string {
  if (resetsAt === undefined) return "";
  const ms = resetsAt - now;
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

/** Last-turn latency: `420ms` under a second, `12.3s` under a minute, else
 *  `1m03s` — longer range than {@link formatDuration} since a turn can run minutes. */
export function formatLatency(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

/** tempo segment: `ttft 420ms · gen 78 tok/s` (either half `—` when unavailable). */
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

/**
 * One window cell. A passed reset says `refilled` rather than drawing a bar for
 * a quota that has already come back, and a stale reading drops its level
 * colour and marks the percent `?` — the same "not current" idiom the peak pill
 * uses, one column wide so it survives to the narrowest terminal.
 */
function windowSpans(
  cell: UsageWindowCell,
  now: number,
  cells: number,
  stale: boolean,
  thresholds: Thresholds,
): Span[] {
  const label: Span = { color: "muted", text: `${cell.label} ` };
  if (windowExpired(cell, now)) return [label, { color: "muted", text: "refilled" }];
  return [
    label,
    {
      color: stale ? "dim" : thresholdColor(cell.utilization, thresholds),
      text: bar(cell.utilization, cells),
    },
    { color: "muted", text: ` ${stale ? "?" : ""}${Math.round(cell.utilization)}%` },
  ];
}

export interface UsageRowOptions {
  now: number;
  /** Bar width in cells. */
  cells: number;
  thresholds: Thresholds;
  freshnessMs: number;
  /** Narrow form: no icon, no inner `·`, no reset countdown, no spelled-out age. */
  compact?: boolean;
}

/** One provider's usage as a line-2 segment: `<icon> Claude 5h <bar> 42% · 7d
 *  <bar> 18%  <reset>  stale 18m`. The `?` marker survives the compact form —
 *  an aged number must never read as a current one at any width. */
export function providerRow(reading: UsageReading, options: UsageRowOptions): Span[] {
  const { now, cells, thresholds, freshnessMs } = options;
  const compact = options.compact === true;
  const stale = readingStale(reading, now, freshnessMs);
  const icon = reading.icon;
  const name = icon === undefined || compact ? reading.label : `${icon} ${reading.label}`;
  const spans: Span[] = [{ color: "text", text: name }];
  reading.windows.forEach((cell, i) => {
    spans.push({ color: "dim", text: i === 0 ? " " : compact ? " " : " · " });
    spans.push(...windowSpans(cell, now, cells, stale, thresholds));
  });
  if (compact) return spans;
  const reset = formatReset(nextReset(reading.windows, now), now);
  if (reset !== "") spans.push({ color: "dim", text: `  ${reset}` });
  if (stale) {
    spans.push({ color: "warning", text: `  stale ${formatElapsed(now - reading.observedAt)}` });
  }
  return spans;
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

/** Drops non-sticky segments right-to-left until the joined line fits
 *  `columns`; sticky segments stay even when they still overflow. */
function fitLine(
  segments: readonly Segment[],
  columns: number,
  separator: string,
  pad: number = 0,
): Segment[] {
  const segmentBar = createSegmentBar({ separator });
  const bySpec = new Map<object, Segment>();
  for (const segment of segments) {
    const spec = {
      text: " ".repeat(segmentWidth(segment) + pad),
      priority: 0,
      ...(segment.sticky === true ? { sticky: true } : {}),
    };
    bySpec.set(spec, segment);
    segmentBar.register(() => spec);
  }
  const kept: Segment[] = [];
  for (const spec of segmentBar.fit(columns)) {
    const segment = bySpec.get(spec);
    if (segment !== undefined) kept.push(segment);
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

function usageThresholdsOf(state: HudState): Thresholds {
  return state.usageThresholds ?? DEFAULT_USAGE_THRESHOLDS;
}

function usageFreshnessOf(state: HudState): number {
  return state.usageFreshnessMs ?? DEFAULT_USAGE_FRESHNESS_MS;
}

/** Line-1 cell ids in default survival order (left → right). */
export const CELL_ORDER_DEFAULT: readonly string[] = [
  "blocked",
  "model",
  "context",
  "usageLimit",
  "tps",
  "follow",
  "branch",
  "profile",
  "agent",
  "agentsPill",
];

/** Line-2 soft segment ids in default order (left → right). */
export const SOFT_ORDER_DEFAULT: readonly string[] = [
  "cost",
  "cache",
  "tokens",
  "latency",
  "egress",
  "usage",
  "elapsed",
  "tempo",
  "goal",
  "dir",
  "plan",
];

/** Every configurable segment id, line-1 cells then line-2 soft segments. */
export const STATUSLINE_SEGMENT_IDS: readonly string[] = [
  ...CELL_ORDER_DEFAULT,
  ...SOFT_ORDER_DEFAULT,
];

/**
 * Emit a line's segments in `order` (a whitelist: ids from the other line are
 * skipped, unlisted ids stay hidden). Absent or empty falls back to the
 * built-in default order, so existing profiles render exactly as before.
 */
function orderedSegments(
  byId: Record<string, readonly Segment[]>,
  order: readonly string[] | undefined,
  defaults: readonly string[],
): Segment[] {
  const ids = order === undefined || order.length === 0 ? defaults : order;
  const out: Segment[] = [];
  for (const id of ids) {
    const segments = byId[id];
    if (segments === undefined) continue;
    out.push(...segments);
  }
  return out;
}

/** Line-1 hard cells, left → right in survival order (agents pill drops first). */
function buildCells(state: HudState, now: number, order?: readonly string[]): Segment[] {
  const cells: Record<string, Segment[]> = {};

  // A live back-off leads the line: it is the one reading that changes what the
  // user does next, so it must survive every width the others are cut at.
  const blocked = blockedFor(state.usage, now);
  if (blocked !== undefined) {
    cells["blocked"] = [
      {
        spans: [{ color: "error", text: `${ICONS.warning} blocked ${formatElapsed(blocked)}` }],
        sticky: true,
      },
    ];
  }

  const model: Span[] = [];
  if (state.modelIcon !== undefined) model.push({ color: "accent", text: `${state.modelIcon} ` });
  model.push({ color: "accent", text: state.modelName });
  if (state.effort !== undefined) model.push({ color: "muted", text: ` ${state.effort}` });
  cells["model"] = [{ spans: model, sticky: true }];

  if (state.contextPercent !== undefined) {
    const pct = Math.round(state.contextPercent);
    const window = state.contextWindow !== undefined ? ` ${formatTokens(state.contextWindow)}` : "";
    if (state.contextMeter === true) {
      const thresholds = state.contextThresholds ?? DEFAULT_CONTEXT_THRESHOLDS;
      cells["context"] = [
        {
          spans: [
            { color: thresholdColor(pct, thresholds), text: `ctx ${bar(pct)} ${pct}%${window}` },
          ],
          sticky: true,
        },
      ];
    } else {
      cells["context"] = [
        { spans: [{ color: contextColor(pct), text: `ctx ${pct}%${window}` }], sticky: true },
      ];
    }
  }

  if (state.usageLimit === true) {
    // Derived here rather than folded into state so the pill and the line-2
    // rows can never disagree about which window is the live constraint.
    const peak = usagePeak(state.usage, now, usageFreshnessOf(state));
    if (peak !== undefined) {
      cells["usageLimit"] = [
        {
          spans: [
            {
              color: peak.stale
                ? "muted"
                : thresholdColor(peak.utilization, usageThresholdsOf(state)),
              text: `${ICONS.gauge} ${peak.stale ? "?" : ""}${Math.round(peak.utilization)}%`,
            },
          ],
          sticky: true,
        },
      ];
    }
  }

  const tps = tpsText(state.tps, state.subagentTps);
  if (tps !== undefined) cells["tps"] = [{ spans: [{ color: "dim", text: tps }] }];

  if (state.follow !== undefined) {
    cells["follow"] = [{ spans: [{ color: "muted", text: `${ICONS.follow} ${state.follow}` }] }];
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
    cells["branch"] = [{ spans }];
  }

  cells["profile"] = [{ spans: [{ color: "success", text: state.profile }] }];
  if (state.activeAgent !== undefined) {
    cells["agent"] = [
      { spans: [{ color: "accent", text: `${ICONS.agent} ${state.activeAgent}` }] },
    ];
  }
  if (state.agentsPill !== undefined) {
    cells["agentsPill"] = [{ spans: [{ color: "warning", text: state.agentsPill }] }];
  }
  return orderedSegments(cells, order, CELL_ORDER_DEFAULT);
}

/** Line-2 soft segments, left → right in survival order (cwd drops first). */
function buildSoft(
  state: HudState,
  now: number,
  cells: number,
  compact: boolean,
  order?: readonly string[],
): Segment[] {
  const soft: Record<string, Segment[]> = {};
  if (state.costUsd !== undefined) {
    const cost = `$${state.costUsd.toFixed(2)}${compact ? "" : " session"}`;
    soft["cost"] = [{ spans: [{ color: "text", text: cost }], sticky: true }];
  }
  if (state.cacheHitPercent !== undefined) {
    soft["cache"] = [
      {
        spans: [{ color: "muted", text: `cache ${Math.round(state.cacheHitPercent)}%` }],
        sticky: true,
      },
    ];
  }
  if (state.tokensUp !== undefined || state.tokensDown !== undefined) {
    soft["tokens"] = [
      {
        spans: [
          {
            color: "muted",
            text: `↑${formatTokens(state.tokensUp ?? 0)} ↓${formatTokens(state.tokensDown ?? 0)}`,
          },
        ],
      },
    ];
  }
  if (state.lastTurnMs !== undefined) {
    soft["latency"] = [
      {
        spans: [{ color: "muted", text: `${ICONS.latency} ${formatLatency(state.lastTurnMs)}` }],
      },
    ];
  }
  if (state.egress !== undefined) {
    const spans: Span[] = [{ color: "muted", text: `${ICONS.egress} ${state.egress.count}` }];
    if (state.egress.newHost !== undefined) {
      spans.push({ color: "warning", text: ` !${state.egress.newHost}` });
    }
    soft["egress"] = [{ spans }];
  }
  const usageOptions: UsageRowOptions = {
    now,
    cells,
    thresholds: usageThresholdsOf(state),
    freshnessMs: usageFreshnessOf(state),
    ...(compact ? { compact } : {}),
  };
  const usageSegments: Segment[] = [];
  state.usage.forEach((reading, i) => {
    usageSegments.push({ spans: providerRow(reading, usageOptions), sticky: i === 0 });
  });
  if (usageSegments.length > 0) soft["usage"] = usageSegments;
  if (state.sessionStartMs !== undefined) {
    soft["elapsed"] = [
      {
        spans: [
          { color: "muted", text: `${ICONS.elapsed} ${formatElapsed(now - state.sessionStartMs)}` },
        ],
      },
    ];
  }
  if (state.tempo !== undefined) {
    soft["tempo"] = [{ spans: tempoSpans(state.tempo) }];
  }
  if (state.goal !== undefined) {
    soft["goal"] = [{ spans: [{ color: "borderAccent", text: ` ${state.goal}` }] }];
  }
  if (state.dir !== undefined) soft["dir"] = [{ spans: [{ color: "dim", text: state.dir }] }];
  // plan mode is a session mode indicator, so it is sticky: it must never be
  // dropped by width fitting while the read-only gate is active.
  if (state.planMode === true) {
    soft["plan"] = [{ spans: [{ color: "accent", text: "plan" }], sticky: true }];
  }
  return orderedSegments(soft, order, SOFT_ORDER_DEFAULT);
}

/** Pure HUD renderer: state → lines of colored spans (no ANSI, no I/O). */
export function renderHud(state: HudState, now: number, columns: number): Span[][] {
  const cells = inlineBarCells(columns);

  const l1 = joinCells(fitLine(buildCells(state, now, state.order), columns, CELL_SEP.text, 2));

  // separator rule between an open Convention-A board and the footer, so the
  // board's last row doesn't visually run into the statusline (core `rule`).
  const ruleRow: Span[][] =
    state.overlayOpen === true && columns > 0
      ? [[{ color: "dim", text: rule()(columns)[0] ?? "" }]]
      : [];

  let soft = fitLine(buildSoft(state, now, cells, false, state.order), columns, SEP.text);
  if (segmentsWidth(soft, visibleWidth(SEP.text), 0) > columns) {
    // sticky segments alone still overflow → re-render them in compact form
    soft = fitLine(buildSoft(state, now, cells, true, state.order), columns, SEP.text);
  }
  const l2 = joinSoft(soft);

  const lines: Span[][] = [...ruleRow, l1, l2];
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
