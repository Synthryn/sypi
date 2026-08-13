/**
 * sypi-statusline/hud-segments — every per-segment renderer: the line-1 chip
 * cells, the line-2 soft segments, the provider-usage rows they share, and the
 * warnings line. Produces segments already in display order; joining them and
 * cutting them to width belongs to hud-layout.
 */
import { TPS_NONE } from "./tempo.ts";
import {
  bar,
  contextColor,
  DEFAULT_CONTEXT_THRESHOLDS,
  formatDuration,
  formatElapsed,
  formatLatency,
  formatReset,
  formatTokens,
  tpsText,
} from "./hud-format.ts";
import { CELL_ORDER_DEFAULT, orderedSegments, SEP, SOFT_ORDER_DEFAULT } from "./hud-layout.ts";
import { ICONS, type HudState, type HudTempo, type Segment, type Span } from "./hud-types.ts";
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

/** fa-lock - the plan-mode read-only gate (NF-patched terminal). */
const PLAN_LOCK = "\u{f023}";

/** tempo segment: `ttft 420ms | gen 78/s` (either half `—` when unavailable). */
export function tempoSpans(tempo: HudTempo): Span[] {
  const spans: Span[] = [
    { color: "muted", text: "ttft " },
    { color: "text", text: tempo.ttftMs !== undefined ? formatDuration(tempo.ttftMs) : TPS_NONE },
    { ...SEP },
    { color: "muted", text: "gen " },
    {
      color: "text",
      text: typeof tempo.tps === "number" ? `${Math.round(tempo.tps)}/s` : TPS_NONE,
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
  /** Narrow form: icon-only provider, no reset countdown or age label. */
  compact?: boolean;
}

/** One provider's usage as a line-2 segment: `<icon> Claude 5h <bar> 42% | 7d
 *  <bar> 18%  <reset>  stale 18m`. The `?` marker survives the compact form —
 *  an aged number must never read as a current one at any width. */
export function providerRow(reading: UsageReading, options: UsageRowOptions): Span[] {
  const { now, cells, thresholds, freshnessMs } = options;
  const compact = options.compact === true;
  const stale = readingStale(reading, now, freshnessMs);
  const icon = reading.icon;
  const name = icon === undefined ? reading.label : compact ? icon : `${icon} ${reading.label}`;
  const spans: Span[] = [{ color: "text", text: name }];
  reading.windows.forEach((cell, i) => {
    spans.push(i === 0 ? { color: "dim", text: " " } : { ...SEP });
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

/** The warnings line: permission bypass and/or ULTRACODE, or empty when neither is active. */
export function warningsRow(state: HudState): Span[] {
  const spans: Span[] = [];
  if (state.bypass === true) {
    // No remedy named: the bypass belongs to the authority and no command
    // currently turns it off, so naming one would send the user nowhere.
    spans.push({ color: "error", text: `${ICONS.warning} PERMISSIONS BYPASSED` });
  }
  if (state.ultracode === true) {
    if (spans.length > 0) spans.push({ color: "dim", text: "  " });
    spans.push({ color: "accent", text: `${ICONS.ultra} ULTRACODE` });
  }
  return spans;
}

function usageThresholdsOf(state: HudState): Thresholds {
  return state.usageThresholds ?? DEFAULT_USAGE_THRESHOLDS;
}

function usageFreshnessOf(state: HudState): number {
  return state.usageFreshnessMs ?? DEFAULT_USAGE_FRESHNESS_MS;
}

/** Line-1 hard cells, left → right in default display order. */
export function buildCells(state: HudState, now: number, order?: readonly string[]): Segment[] {
  const cells: Record<string, Segment[]> = {};

  // A live back-off leads the line: it is the one reading that changes what the
  // user does next, so it stays first in every wrapped layout.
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
  if (state.modelIcon !== undefined)
    model.push({ color: "accent", text: `${state.modelIcon} `, action: "model" });
  const modelParts = state.modelName.split(SEP.text);
  modelParts.forEach((part, index) => {
    if (index > 0) model.push({ ...SEP });
    model.push({ color: "accent", text: part, action: "model" });
  });
  if (state.effort !== undefined) {
    model.push({ ...SEP });
    model.push({ color: "muted", text: `${ICONS.effort} ${state.effort}`, action: "effort" });
  }
  cells["model"] = [{ spans: model, sticky: true }];

  if (state.contextPercent !== undefined) {
    const pct = Math.round(state.contextPercent);
    const window = state.contextWindow !== undefined ? ` ${formatTokens(state.contextWindow)}` : "";
    if (state.contextMeter === true) {
      const thresholds = state.contextThresholds ?? DEFAULT_CONTEXT_THRESHOLDS;
      cells["context"] = [
        {
          spans: [
            {
              color: thresholdColor(pct, thresholds),
              text: `${ICONS.context} ${bar(pct)} ${pct}%${window}`,
              action: "context",
            },
          ],
          sticky: true,
        },
      ];
    } else {
      cells["context"] = [
        {
          spans: [
            {
              color: contextColor(pct),
              text: `${ICONS.context} ${pct}%${window}`,
              action: "context",
            },
          ],
          sticky: true,
        },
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
              action: "usage",
            },
          ],
          sticky: true,
        },
      ];
    }
  }

  const tps = tpsText(state.tps, state.subagentTps);
  if (tps !== undefined)
    cells["tps"] = [{ spans: [{ color: "dim", text: `${ICONS.tps} ${tps}` }] }];

  if (state.follow !== undefined) {
    cells["follow"] = [{ spans: [{ color: "muted", text: `${ICONS.follow} ${state.follow}` }] }];
  }

  if (state.branch !== undefined) {
    const spans: Span[] = [{ color: "text", text: `${ICONS.branch} ${state.branch}` }];
    if (state.unpushed !== undefined && state.unpushed > 0) {
      spans.push({ color: "accent", text: ` ↑${state.unpushed}` });
    }
    if (state.diff !== undefined && state.diff.files > 0) {
      spans.push({ color: "dim", text: `  ${state.diff.files}` });
      spans.push({ color: "success", text: ` +${state.diff.insertions}` });
      spans.push({ color: "error", text: ` -${state.diff.deletions}` });
    }
    cells["branch"] = [{ spans }];
  }

  cells["profile"] = [
    {
      spans: [{ color: "success", text: `${ICONS.profile} ${state.profile}`, action: "profile" }],
      sticky: true,
    },
  ];
  if (state.activeAgent !== undefined) {
    cells["agent"] = [
      { spans: [{ color: "accent", text: `${ICONS.agent} ${state.activeAgent}` }] },
    ];
  }
  if (state.agentsPill !== undefined) {
    cells["agentsPill"] = [{ spans: [{ color: "accent", text: state.agentsPill }] }];
  }
  return orderedSegments(cells, order, CELL_ORDER_DEFAULT);
}

/** Line-2 soft segments, left → right in default display order. */
export function buildSoft(
  state: HudState,
  now: number,
  cells: number,
  compact: boolean,
  order?: readonly string[],
): Segment[] {
  const soft: Record<string, Segment[]> = {};
  if (state.costUsd !== undefined) {
    const cost = `$${state.costUsd.toFixed(2)}`;
    soft["cost"] = [
      {
        spans: [{ color: "text", text: `${ICONS.cost} ${cost}`, action: "usage" }],
        sticky: true,
      },
    ];
  }
  if (state.cacheHitPercent !== undefined) {
    soft["cache"] = [
      {
        spans: [
          {
            color: "muted",
            text: `${ICONS.cache} ${Math.round(state.cacheHitPercent)}%`,
            action: "usage",
          },
        ],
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
            text: `${ICONS.tokensUp} ↑${formatTokens(state.tokensUp ?? 0)} ${ICONS.tokensDown} ↓${formatTokens(state.tokensDown ?? 0)}`,
            action: "usage",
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
    usageSegments.push({
      spans: providerRow(reading, usageOptions).map((span) => ({ ...span, action: "usage" })),
      sticky: i === 0,
    });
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
    soft["tempo"] = [
      { spans: [{ color: "muted", text: `${ICONS.tempo} ` }, ...tempoSpans(state.tempo)] },
    ];
  }
  if (state.dir !== undefined)
    soft["dir"] = [{ spans: [{ color: "dim", text: `${ICONS.directory} ${state.dir}` }] }];
  if (state.goal !== undefined) {
    soft["goal"] = [{ spans: [{ color: "borderAccent", text: ` ${state.goal}` }] }];
  }
  // The current session mode is sticky so approval behavior never disappears
  // at narrow widths. The stable `plan` segment id preserves saved HUD orders.
  if (state.sessionMode !== undefined) {
    const modeSpans: Span[] =
      state.sessionMode === "plan"
        ? [
            {
              color: "warning",
              text: ` ${PLAN_LOCK} plan`,
              bg: "toolPendingBg",
              action: "plan",
            },
            { ...SEP, bg: "toolPendingBg" },
            { color: "text", text: "read-only", bg: "toolPendingBg", action: "plan" },
          ]
        : state.sessionMode === "auto"
          ? [
              { color: "warning", text: " auto", bg: "toolPendingBg", action: "plan" },
              { ...SEP, bg: "toolPendingBg" },
              { color: "text", text: "no prompts", bg: "toolPendingBg", action: "plan" },
            ]
          : [
              { color: "muted", text: "mode ", action: "plan" },
              { color: "text", text: "normal", action: "plan" },
              { ...SEP },
              { color: "muted", text: "asks", action: "plan" },
            ];
    soft["plan"] = [
      {
        spans: modeSpans,
        sticky: true,
      },
    ];
  }
  return orderedSegments(soft, order, SOFT_ORDER_DEFAULT);
}
