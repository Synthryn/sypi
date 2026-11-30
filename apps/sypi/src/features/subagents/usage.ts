import type { ChildUsage } from "../../../../../packages/protocol/src/child-work-contract.ts";
import type { StatsConfig } from "../../config/domains/stats.ts";
import type { SubagentState } from "../../runtime/subagents.ts";
import { formatCost, formatTokens } from "../stats/format.ts";

/** How a finished child ended, in a word. */
export const OUTCOME_WORD: Readonly<Partial<Record<SubagentState, string>>> = {
  completed: "done",
  failed: "failed",
  stopped: "stopped",
  unknown: "unknown",
};

/** `9.1k tokens · $0.04`: the total and cost only, for rows with little room. */
export function briefUsage(usage: ChildUsage | undefined, stats: StatsConfig): string | undefined {
  if (usage === undefined || usage.inputTokens + usage.outputTokens === 0) return undefined;
  return [
    `${formatTokens(usage.inputTokens + usage.outputTokens, stats)} tokens`,
    ...(usage.costMicroUsd === undefined ? [] : [formatCost(usage.costMicroUsd / 1e6, stats)]),
  ].join(" \u00b7 ");
}

/** `12.3k in · 1.2k out · 8.0k cached · $0.04`; `undefined` until the child has used anything. */
export function usageText(usage: ChildUsage | undefined, stats: StatsConfig): string | undefined {
  if (usage === undefined || usage.inputTokens + usage.outputTokens === 0) return undefined;
  return [
    `${formatTokens(usage.inputTokens, stats)} in`,
    `${formatTokens(usage.outputTokens, stats)} out`,
    ...(usage.cachedInputTokens > 0
      ? [`${formatTokens(usage.cachedInputTokens, stats)} cached`]
      : []),
    ...(usage.costMicroUsd === undefined ? [] : [formatCost(usage.costMicroUsd / 1e6, stats)]),
  ].join(" \u00b7 ");
}
