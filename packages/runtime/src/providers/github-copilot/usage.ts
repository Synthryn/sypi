import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, limitWindow } from "../_shared/limit-windows.ts";
import { object } from "../_shared/wire-values.ts";

const USAGE_URL = "https://api.github.com/copilot_internal/user";

/** `host` is the GitHub Enterprise domain; omitted for github.com. */
export function copilotUsageRequest(
  token: string,
  host?: string,
): { url: string; headers: Record<string, string> } {
  return {
    url: host === undefined ? USAGE_URL : `https://api.${host}/copilot_internal/user`,
    headers: {
      accept: "application/json",
      authorization: `token ${token}`,
      "user-agent": "sypi",
      "x-github-api-version": "2026-08-01",
    },
  };
}

const SNAPSHOTS = [
  ["premium_interactions", "premium", "Premium requests"],
  ["chat", "chat", "Chat"],
  ["completions", "completions", "Completions"],
] as const;

/** Monthly premium/chat/completions allowances; unlimited snapshots have nothing to run out of. */
export function parseCopilotUsage(
  json: unknown,
  context: { provider: string; accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const raw = object(json);
  const snapshots = object(raw?.["quota_snapshots"]);
  const plan = raw?.["copilot_plan"];
  if (!raw || (!snapshots && typeof plan !== "string")) return undefined;
  const resetText = raw["quota_reset_date_utc"] ?? raw["quota_reset_date"];
  const reset = typeof resetText === "string" ? Date.parse(resetText) : Number.NaN;
  const windows: ProviderLimitWindow[] = [];
  for (const [key, id, label] of SNAPSHOTS) {
    const snapshot = object(snapshots?.[key]);
    if (!snapshot || snapshot["unlimited"] === true) continue;
    const remainingPercent = finiteNumber(snapshot["percent_remaining"]);
    const entitlement = finiteNumber(snapshot["entitlement"]);
    const remaining = finiteNumber(snapshot["remaining"]);
    const used =
      remainingPercent !== null
        ? 100 - remainingPercent
        : entitlement !== null && entitlement > 0 && remaining !== null
          ? ((entitlement - remaining) / entitlement) * 100
          : null;
    if (used === null) continue;
    windows.push(
      limitWindow(id, label, used, Number.isFinite(reset) ? reset : null, null, context.warnAt),
    );
  }
  return buildLimits({
    provider: context.provider,
    accountId: context.accountId,
    billing: "subscription",
    source: "usage-endpoint",
    windows,
    now: context.now,
    plan: typeof plan === "string" ? plan : null,
  });
}
