import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, limitWindow } from "../_shared/limit-windows.ts";
import { windowId } from "../_shared/window-id.ts";
import { object } from "../_shared/wire-values.ts";

const USAGE_URL = "https://api.z.ai/api/monitor/usage/quota/limit";

export function zaiUsageRequest(apiKey: string): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: USAGE_URL,
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
  };
}

/** Length in minutes of the host's `unit` codes: 3 hours, 5 months (30 days), 6 weeks. */
const UNIT_MINUTES: Record<number, number> = { 3: 60, 5: 43_200, 6: 10_080 };

/**
 * Token windows (`TOKENS_LIMIT`, e.g. `5h`) and the monthly tool-call allowance (`TIME_LIMIT`).
 * The tool-call window is scoped (`tools:<span>`) so an exhausted allowance never pauses chat.
 */
export function parseZaiUsage(
  json: unknown,
  context: { provider: string; accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const data = object(object(json)?.["data"]);
  if (!data || !Array.isArray(data["limits"])) return undefined;
  const windows: ProviderLimitWindow[] = [];
  for (const row of data["limits"] as unknown[]) {
    const entry = object(row);
    const type = entry?.["type"];
    if (!entry || (type !== "TOKENS_LIMIT" && type !== "TIME_LIMIT")) continue;
    const unit = UNIT_MINUTES[finiteNumber(entry["unit"]) ?? -1];
    const count = finiteNumber(entry["number"]);
    const minutes = unit !== undefined && count !== null ? unit * count : null;
    const total = finiteNumber(entry["usage"]);
    const current = finiteNumber(entry["currentValue"]);
    const percent =
      finiteNumber(entry["percentage"]) ??
      (total !== null && total > 0 && current !== null ? (current / total) * 100 : null);
    if (percent === null) continue;
    const span = windowId(minutes);
    windows.push(
      limitWindow(
        type === "TOKENS_LIMIT" ? (span ?? "tokens") : `tools:${span ?? "limit"}`,
        type === "TOKENS_LIMIT" ? "Tokens" : "Tool calls",
        percent,
        finiteNumber(entry["nextResetTime"]),
        minutes,
        context.warnAt,
      ),
    );
  }
  if (windows.length === 0) return undefined;
  const level = data["level"];
  return buildLimits({
    provider: context.provider,
    accountId: context.accountId,
    billing: "subscription",
    source: "usage-endpoint",
    windows,
    now: context.now,
    plan: typeof level === "string" ? level : null,
  });
}
