/**
 * jardopi-core/context-fill — the ONE context-fill helper (T-190/T-194).
 *
 * Both jardopi-compaction (its ambient/nudge zone, T-190) and jardopi-statusline
 * (the `ctx N%` cell color and the T-194 session counter's fill color) consume
 * this, so the fill percent and its warn/red zones live in core (second-consumer
 * promotion, PLAN Part 1.5 §3). Pure — no host calls, no theme types: the zone
 * is a plain label the statusline maps to a maple token, the compaction ext
 * uses the percent for its nudge gate.
 */

/** The shape of `ctx.getContextUsage()` the fill helper reads (fake-able in tests). */
export interface ContextUsageLike {
  /** Estimated context tokens, or null when unknown (e.g. right after compaction). */
  tokens: number | null;
  contextWindow: number;
  /** Fill as a percentage of the window, or null when tokens is unknown. */
  percent: number | null;
}

/** Warn zone: fill at or above this percent is "getting full". */
export const CONTEXT_WARN_PCT = 70;
/** Red zone: fill at or above this percent is "almost full". */
export const CONTEXT_RED_PCT = 90;

/** Context-fill zone label — statusline maps it to a theme color, compaction gates on it. */
export type ContextFillLevel = "ok" | "warn" | "red";

/** Zone for a fill percentage: ok → warn ≥70 → red ≥90. */
export function contextFillLevel(percent: number): ContextFillLevel {
  if (percent >= CONTEXT_RED_PCT) return "red";
  if (percent >= CONTEXT_WARN_PCT) return "warn";
  return "ok";
}

/**
 * Fill percentage from a `getContextUsage()`-like value, or undefined when the
 * usage is missing or the token count is unknown. Prefers the host-reported
 * `percent`; falls back to `tokens / contextWindow` when only those are present.
 */
export function contextFillPercent(usage: ContextUsageLike | undefined): number | undefined {
  if (usage === undefined) return undefined;
  if (usage.percent !== null) return usage.percent;
  if (usage.tokens !== null && usage.contextWindow > 0) {
    return (usage.tokens / usage.contextWindow) * 100;
  }
  return undefined;
}
