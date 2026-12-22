import type { ProviderLimits } from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, limitWindow } from "../_shared/limit-windows.ts";
import { object } from "../_shared/wire-values.ts";

const KEY_URL = "https://openrouter.ai/api/v1/key";

export function openrouterKeyRequest(apiKey: string): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: KEY_URL,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
  };
}

const RESET_MINUTES = { daily: 1440, weekly: 10080, monthly: 43200 } as const;
/** Next UTC boundary of the key's budget cycle (OpenRouter resets credit limits at 00:00 UTC). */
function nextReset(cycle: keyof typeof RESET_MINUTES, now: number): number {
  const date = new Date(now);
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  if (cycle === "daily") return day + 86_400_000;
  if (cycle === "weekly") return day + (8 - (date.getUTCDay() || 7)) * 86_400_000;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/**
 * Key budget for an API-billed route: the spend limit and its cycle (daily/weekly/monthly).
 * A key without a limit reports spend only, with no window, because nothing can block it.
 */
export function parseOpenRouterKey(
  json: unknown,
  context: { accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const data = object(object(json)?.["data"]);
  if (!data) return undefined;
  const usage = finiteNumber(data["usage"]);
  if (usage === null || usage < 0) return undefined;
  const limit = finiteNumber(data["limit"]);
  const remaining = finiteNumber(data["limit_remaining"]);
  const cycle = data["limit_reset"];
  const cycleName = cycle === "daily" || cycle === "weekly" || cycle === "monthly" ? cycle : null;
  const windows =
    limit !== null && limit > 0
      ? [
          limitWindow(
            cycleName ?? "spend",
            cycleName === null
              ? "Credit limit"
              : `${cycleName[0]?.toUpperCase()}${cycleName.slice(1)} credit limit`,
            ((remaining === null ? usage : limit - remaining) / limit) * 100,
            cycleName === null ? null : nextReset(cycleName, context.now),
            cycleName === null ? null : RESET_MINUTES[cycleName],
            context.warnAt,
          ),
        ]
      : [];
  return buildLimits({
    provider: "openrouter",
    accountId: context.accountId,
    billing: "API billing",
    source: "key-endpoint",
    windows,
    now: context.now,
    plan: data["is_free_tier"] === true ? "free" : null,
    spend: { used: usage, limit, unit: "USD" },
  });
}
