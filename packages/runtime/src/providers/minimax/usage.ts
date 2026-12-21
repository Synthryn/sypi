import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, limitWindow, record } from "../_shared/limit-windows.ts";

const PATH = "/v1/api/openplatform/coding_plan/remains";

/** `china` selects the minimaxi.com platform; otherwise minimax.io. */
export function minimaxUsageRequest(
  apiKey: string,
  china: boolean,
): { url: string; headers: Record<string, string> } {
  return {
    url: `https://www.${china ? "minimaxi.com" : "minimax.io"}${PATH}`,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
  };
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}

/**
 * One interval allowance per model. The first model listed is the plan's main one and becomes
 * the account window `interval`; the rest are scoped (`interval:<model>`) and never block chat.
 * On this host `current_interval_usage_count` reports the REMAINING count, not the used one.
 */
export function parseMinimaxUsage(
  json: unknown,
  context: { provider: string; accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const rows = record(json)?.["model_remains"];
  if (!Array.isArray(rows)) return undefined;
  const windows: ProviderLimitWindow[] = [];
  for (const row of rows as unknown[]) {
    const entry = record(row);
    const name = entry?.["model_name"];
    const total = finiteNumber(entry?.["current_interval_total_count"]);
    const remaining = finiteNumber(entry?.["current_interval_usage_count"]);
    if (!entry || typeof name !== "string" || total === null || total <= 0 || remaining === null)
      continue;
    const start = finiteNumber(entry["start_time"]);
    const end = finiteNumber(entry["end_time"]);
    const left = finiteNumber(entry["remains_time"]);
    windows.push(
      limitWindow(
        windows.length === 0 ? "interval" : `interval:${slug(name)}`,
        name,
        ((total - remaining) / total) * 100,
        end ?? (left === null ? null : context.now + left),
        start !== null && end !== null ? Math.round((end - start) / 60_000) : null,
        context.warnAt,
      ),
    );
  }
  if (windows.length === 0) return undefined;
  return buildLimits({
    provider: context.provider,
    accountId: context.accountId,
    billing: "subscription",
    source: "usage-endpoint",
    windows,
    now: context.now,
  });
}
