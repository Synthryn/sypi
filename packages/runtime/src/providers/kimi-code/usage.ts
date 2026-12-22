import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, isoMillis, limitWindow } from "../_shared/limit-windows.ts";
import { windowId } from "../_shared/window-id.ts";
import { kimiCodeHeaders } from "./index.ts";
import { object } from "../_shared/wire-values.ts";

/** `endpoint` is the provider's chat endpoint; the usage document sits beside it. */
export function kimiUsageRequest(
  endpoint: string,
  token: string,
  accountId: string,
): { url: string; headers: Record<string, string> } {
  return {
    url: endpoint.replace(/\/chat\/completions$/u, "/usages"),
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
      ...kimiCodeHeaders(accountId),
    },
  };
}

const UNIT_MINUTES: Record<string, number> = {
  TIME_UNIT_MINUTE: 1,
  TIME_UNIT_HOUR: 60,
  TIME_UNIT_DAY: 1440,
};

function quota(
  value: unknown,
  id: string,
  label: string,
  minutes: number | null,
  warnAt?: number,
): ProviderLimitWindow | undefined {
  const raw = object(value);
  const limit = finiteNumber(raw?.["limit"]);
  if (!raw || limit === null || limit <= 0) return undefined;
  const remaining = finiteNumber(raw["remaining"]);
  const used = remaining !== null ? limit - remaining : finiteNumber(raw["used"]);
  if (used === null) return undefined;
  return limitWindow(id, label, (used / limit) * 100, isoMillis(raw["resetTime"]), minutes, warnAt);
}

/** The plan's overall quota (`plan`) plus each rolling window in `limits[]` (e.g. `5h`). */
export function parseKimiUsage(
  json: unknown,
  context: { provider: string; accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const raw = object(json);
  if (!raw) return undefined;
  const windows: ProviderLimitWindow[] = [];
  const overall = quota(raw["usage"], "plan", "Plan quota", null, context.warnAt);
  if (overall) windows.push(overall);
  const rows = Array.isArray(raw["limits"]) ? (raw["limits"] as unknown[]) : [];
  rows.forEach((row, index) => {
    const entry = object(row);
    const span = object(entry?.["window"]);
    const unit = UNIT_MINUTES[String(span?.["timeUnit"])];
    const length = finiteNumber(span?.["duration"]);
    const minutes = unit !== undefined && length !== null ? unit * length : null;
    const id = windowId(minutes) ?? `limit${index + 1}`;
    const window = quota(entry?.["detail"], id, `${id} window`, minutes, context.warnAt);
    if (window) windows.push(window);
  });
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
