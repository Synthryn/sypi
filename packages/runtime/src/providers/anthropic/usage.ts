import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import {
  buildLimits,
  finiteNumber,
  isoMillis,
  limitWindow,
  record,
} from "../_shared/limit-windows.ts";
import { anthropicSubscription } from "./subscription.ts";

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

export function anthropicUsageRequest(accessToken: string): {
  url: string;
  headers: Record<string, string>;
} {
  return {
    url: USAGE_URL,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      "anthropic-beta": anthropicSubscription.headers["anthropic-beta"],
      "user-agent": anthropicSubscription.headers["user-agent"],
    },
  };
}

function bucket(
  value: unknown,
  id: string,
  label: string,
  minutes: number | null,
  warnAt?: number,
): ProviderLimitWindow | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const percent = finiteNumber(raw["utilization"] ?? raw["percent"]);
  const reset = isoMillis(raw["resets_at"]);
  return percent === null && reset === null
    ? undefined
    : limitWindow(id, label, percent, reset, minutes, warnAt);
}
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}

/**
 * Parses the subscription usage document: account-wide 5-hour and 7-day buckets, per-model
 * weekly caps (legacy `seven_day_<model>` fields and `limits[]` rows scoped to a model), and
 * the optional monthly extra-usage credit budget. Percentages here are 0-100.
 */
export function parseAnthropicUsage(
  json: unknown,
  context: { accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const payload = record(json);
  if (!payload) return undefined;
  const windows = new Map<string, ProviderLimitWindow>();
  const add = (window: ProviderLimitWindow | undefined) => {
    if (window && !windows.has(window.id)) windows.set(window.id, window);
  };
  const warnAt = context.warnAt;
  add(bucket(payload["five_hour"], "5h", "5-hour", 300, warnAt));
  add(bucket(payload["seven_day"], "7d", "7-day", 10080, warnAt));
  for (const model of ["opus", "sonnet"])
    add(bucket(payload[`seven_day_${model}`], `7d:${model}`, `7-day ${model}`, 10080, warnAt));
  const rows = Array.isArray(payload["limits"]) ? payload["limits"] : [];
  for (const row of rows) {
    const entry = record(row);
    if (!entry) continue;
    const kind = entry["kind"];
    const name = record(record(entry["scope"])?.["model"])?.["display_name"];
    if (kind === "session") add(bucket(entry, "5h", "5-hour", 300, warnAt));
    else if (kind === "weekly_all") add(bucket(entry, "7d", "7-day", 10080, warnAt));
    else if (kind === "weekly_scoped" && typeof name === "string" && slug(name))
      add(bucket(entry, `7d:${slug(name)}`, `7-day ${name.trim().slice(0, 40)}`, 10080, warnAt));
  }
  let spend: ProviderLimits["spend"] = null;
  const extra = record(payload["extra_usage"]);
  const limit = finiteNumber(extra?.["monthly_limit"]);
  const used = finiteNumber(extra?.["used_credits"]);
  if (extra?.["is_enabled"] === true && used !== null && used >= 0) {
    const places = finiteNumber(extra["decimal_places"]);
    const scale = 10 ** (places !== null && places >= 0 && places <= 6 ? Math.trunc(places) : 2);
    const currency = typeof extra["currency"] === "string" ? extra["currency"].slice(0, 8) : "USD";
    spend = { used: used / scale, limit: limit === null ? null : limit / scale, unit: currency };
    if (limit !== null && limit > 0)
      add(limitWindow("monthly", "Monthly extra usage", (used / limit) * 100, null, null, warnAt));
  }
  if (windows.size === 0 && spend === null) return undefined;
  return buildLimits({
    provider: "anthropic",
    accountId: context.accountId,
    billing: "subscription",
    source: "usage-endpoint",
    windows: [...windows.values()],
    now: context.now,
    spend,
  });
}
