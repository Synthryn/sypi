import type {
  ProviderLimits,
  ProviderLimitWindow,
} from "../../../../protocol/src/provider-limits.ts";
import { buildLimits, limitWindow } from "./limit-windows.ts";
import { retryAfterMs } from "./probe.ts";
import { readSubscriptionUsage } from "./subscription-usage.ts";

export const ID_BY_MINUTES: Readonly<Record<number, { id: string; label: string }>> = {
  300: { id: "5h", label: "5-hour" },
  10080: { id: "7d", label: "7-day" },
};
const NAMED = {
  "five-hour": { id: "5h", label: "5-hour" },
  "seven-day": { id: "7d", label: "7-day" },
  primary: { id: "primary", label: "Primary" },
  secondary: { id: "secondary", label: "Secondary" },
} as const;

/**
 * Limits from one response's headers. A `retry-after` on a 429 becomes an exhausted `retry`
 * window so the runtime can pause until the provider-stated time even when no quota header exists;
 * a 429 with nothing stated takes the caller's backoff step.
 */
export function limitsFromHeaders(input: {
  provider: string;
  accountId: string;
  headers: Headers;
  status: number;
  now: number;
  billing?: ProviderLimits["billing"];
  warnAt?: number;
  /** Wait for a 429 that states no reset at all; undefined leaves such a 429 without a pause. */
  unstatedWaitMs?: () => number | undefined;
}): ProviderLimits | undefined {
  const reported = readSubscriptionUsage(input.provider, input.headers, input.now);
  const windows: ProviderLimitWindow[] = (reported?.windows ?? []).map((window) => {
    const known =
      (window.windowMinutes === null ? undefined : ID_BY_MINUTES[window.windowMinutes]) ??
      NAMED[window.name];
    return limitWindow(
      known.id,
      known.label,
      window.usedPercent,
      Date.parse(window.resetsAt),
      window.windowMinutes,
      input.warnAt,
    );
  });
  if (input.status === 429 && !windows.some((window) => window.status === "exhausted")) {
    const wait = retryAfterMs(input.headers, input.now) ?? input.unstatedWaitMs?.();
    if (wait !== undefined)
      windows.push(limitWindow("retry", "Rate limited", 100, input.now + wait, null));
  }
  if (windows.length === 0) return undefined;
  return buildLimits({
    provider: input.provider,
    accountId: input.accountId,
    billing: input.billing ?? "subscription",
    source: input.status === 429 ? "rate-limit-error" : "response-headers",
    windows,
    now: input.now,
  });
}
