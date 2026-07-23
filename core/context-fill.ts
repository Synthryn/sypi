/**
 * jardopi-core/context-fill — the ONE context-fill helper, shared by
 * jardopi-compaction and jardopi-statusline (L1 core-promotion).
 */

/** The shape of `ctx.getContextUsage()` the fill helper reads (fake-able in tests). */
export interface ContextUsageLike {
  /** Estimated context tokens, or null when unknown (e.g. right after compaction). */
  tokens: number | null;
  contextWindow: number;
  /** Fill as a percentage of the window, or null when tokens is unknown. */
  percent: number | null;
}

export const CONTEXT_WARN_PCT = 70;
export const CONTEXT_RED_PCT = 90;

/** Context-fill zone label — statusline maps it to a theme color, compaction gates on it. */
export type ContextFillLevel = "ok" | "warn" | "red";

export function contextFillLevel(percent: number): ContextFillLevel {
  if (percent >= CONTEXT_RED_PCT) return "red";
  if (percent >= CONTEXT_WARN_PCT) return "warn";
  return "ok";
}

/**
 * Fill percentage from a `getContextUsage()`-like value, undefined when
 * missing/unknown. Prefers host-reported `percent`, falls back to a ratio.
 */
export function contextFillPercent(usage: ContextUsageLike | undefined): number | undefined {
  if (usage === undefined) return undefined;
  if (usage.percent !== null) return usage.percent;
  if (usage.tokens !== null && usage.contextWindow > 0) {
    return (usage.tokens / usage.contextWindow) * 100;
  }
  return undefined;
}
