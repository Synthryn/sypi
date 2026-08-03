/** Context usage shape accepted by context-fill policy. */
export interface ContextUsageLike {
  readonly tokens: number | null;
  readonly contextWindow: number;
  readonly percent: number | null;
}

export const CONTEXT_WARN_PCT = 70;
export const CONTEXT_RED_PCT = 90;

export type ContextFillLevel = "ok" | "warn" | "red";

export function contextFillLevel(percent: number): ContextFillLevel {
  if (percent >= CONTEXT_RED_PCT) return "red";
  if (percent >= CONTEXT_WARN_PCT) return "warn";
  return "ok";
}

/** Prefer host-reported fill, then derive it when token counts are available. */
export function contextFillPercent(usage: ContextUsageLike | undefined): number | undefined {
  if (usage === undefined) return undefined;
  if (usage.percent !== null) return usage.percent;
  if (usage.tokens !== null && usage.contextWindow > 0) {
    return (usage.tokens / usage.contextWindow) * 100;
  }
  return undefined;
}
