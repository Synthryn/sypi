import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, finiteNumber, limitWindow, record } from "../_shared/limit-windows.ts";
import { openaiSubscription } from "./subscription.ts";

const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

export function codexUsageRequest(
  accessToken: string,
  chatgptAccountId: string,
): { url: string; headers: Record<string, string> } {
  return {
    url: USAGE_URL,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      [openaiSubscription.accountHeader]: chatgptAccountId,
      originator: openaiSubscription.headers.originator,
    },
  };
}

const SHORT: Readonly<Record<number, { id: string; label: string }>> = {
  300: { id: "5h", label: "5-hour" },
  10080: { id: "7d", label: "7-day" },
};
function codexWindow(
  value: unknown,
  fallback: { id: string; label: string },
  prefix: string,
  now: number,
  warnAt?: number,
): ProviderLimitWindow | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const percent = finiteNumber(raw["used_percent"]);
  const seconds = finiteNumber(raw["limit_window_seconds"]);
  const minutes = seconds === null || seconds <= 0 ? null : Math.round(seconds / 60);
  const at = finiteNumber(raw["reset_at"]);
  const after = finiteNumber(raw["reset_after_seconds"]);
  const reset =
    at !== null && at > 0 ? at * 1000 : after !== null && after >= 0 ? now + after * 1000 : null;
  if (percent === null && reset === null) return undefined;
  const known = (minutes === null ? undefined : SHORT[minutes]) ?? fallback;
  return limitWindow(`${prefix}${known.id}`, known.label, percent, reset, minutes, warnAt);
}

/**
 * Parses the ChatGPT-plan usage document: the primary and secondary rate-limit windows
 * (named 5h / 7d by their reported length), per-feature additional limits, and the credit
 * balance. `limit_reached` on a window pins it exhausted even if its percent rounds below 100.
 */
export function parseCodexUsage(
  json: unknown,
  context: { accountId: string; now: number; warnAt?: number },
): ProviderLimits | undefined {
  const payload = record(json);
  if (!payload) return undefined;
  const windows: ProviderLimitWindow[] = [];
  const take = (limit: unknown, prefix: string) => {
    const raw = record(limit);
    if (!raw) return;
    const found = [
      codexWindow(
        raw["primary_window"],
        { id: "primary", label: "Primary" },
        prefix,
        context.now,
        context.warnAt,
      ),
      codexWindow(
        raw["secondary_window"],
        { id: "secondary", label: "Secondary" },
        prefix,
        context.now,
        context.warnAt,
      ),
    ].filter((window): window is ProviderLimitWindow => window !== undefined);
    // The verdict is shared by both windows; the fullest one is the binding one.
    const fullest = found.reduce(
      (best, window) => ((window.usedPercent ?? -1) > (best?.usedPercent ?? -1) ? window : best),
      found[0],
    );
    const blocked = raw["limit_reached"] === true || raw["allowed"] === false;
    for (const window of found) {
      const pinned =
        blocked && window === fullest
          ? limitWindow(
              window.id,
              window.label,
              100,
              window.resetsAt === null ? null : Date.parse(window.resetsAt),
              window.windowMinutes,
            )
          : window;
      if (!windows.some((other) => other.id === pinned.id)) windows.push(pinned);
    }
  };
  take(payload["rate_limit"], "");
  const extras = Array.isArray(payload["additional_rate_limits"])
    ? payload["additional_rate_limits"]
    : [];
  for (const extra of extras) {
    const entry = record(extra);
    const feature = entry?.["metered_feature"] ?? entry?.["limit_name"];
    const name = (typeof feature === "string" ? feature : "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 24);
    if (name) take(entry?.["rate_limit"], `${name}:`);
  }
  const plan = typeof payload["plan_type"] === "string" ? payload["plan_type"].slice(0, 32) : null;
  if (windows.length === 0) return undefined;
  return buildLimits({
    provider: "openai-codex",
    accountId: context.accountId,
    billing: "subscription",
    source: "usage-endpoint",
    windows,
    now: context.now,
    plan,
  });
}
