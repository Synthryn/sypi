/**
 * Usage and rate-limit windows a provider reported for one account. Nothing here is inferred
 * from token counts: a window exists only when the provider stated it, and `resetsAt` is the
 * provider's own reset time. The runtime pauses a blocked account until `blockedUntil` and
 * resumes automatically; the client renders `windows` in the subscription status segment.
 */
export type ProviderLimitStatus = "ok" | "warning" | "exhausted" | "unknown";
export type ProviderLimitSource =
  | "response-headers"
  | "usage-endpoint"
  | "key-endpoint"
  | "rate-limit-error";
export interface ProviderLimitWindow {
  /** Stable slug: `5h`, `7d`, `monthly`, `daily`, `primary`, `secondary`, `7d:<model>`, `spend`. */
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number | null;
  /** ISO time the provider says the window resets; null when it did not say. */
  readonly resetsAt: string | null;
  readonly windowMinutes: number | null;
  readonly status: ProviderLimitStatus;
}
export interface ProviderSpend {
  readonly used: number;
  readonly limit: number | null;
  readonly unit: string;
}
export interface ProviderLimits {
  readonly provider: string;
  readonly accountId: string;
  readonly billing: "subscription" | "API billing";
  readonly plan: string | null;
  readonly observedAt: string;
  readonly source: ProviderLimitSource;
  readonly windows: readonly ProviderLimitWindow[];
  /** ISO time when every exhausted window has reset; null when nothing blocks the account. */
  readonly blockedUntil: string | null;
  readonly spend: ProviderSpend | null;
}
export interface ProviderLimitsEvent {
  readonly type: "provider.limits";
  readonly limits: ProviderLimits;
}
/** Percent at or above which a window is `warning`; the status segment makes it configurable. */
export const DEFAULT_LIMIT_WARNING_PERCENT = 80;

export function limitStatus(
  usedPercent: number | null,
  warnAt: number = DEFAULT_LIMIT_WARNING_PERCENT,
): ProviderLimitStatus {
  if (usedPercent === null) return "unknown";
  return usedPercent >= 100 ? "exhausted" : usedPercent >= warnAt ? "warning" : "ok";
}

/**
 * The runtime may resume once every exhausted account-wide window has reset. Windows scoped to
 * one model or feature (an id containing `:`) never block the account. An exhausted window with
 * no reset time has no known end, so it contributes nothing; callers read `status` for that case.
 */
export function blockedUntil(windows: readonly ProviderLimitWindow[], now: number): string | null {
  let until = -Infinity;
  for (const window of windows) {
    if (window.status !== "exhausted" || window.resetsAt === null || window.id.includes(":"))
      continue;
    const reset = Date.parse(window.resetsAt);
    if (reset > now && reset > until) until = reset;
  }
  return Number.isFinite(until) ? new Date(until).toISOString() : null;
}

function span(milliseconds: number): string {
  const minutes = Math.max(0, Math.ceil(milliseconds / 60_000));
  if (minutes >= 2880) return `${Math.round(minutes / 1440)}d`;
  if (minutes >= 120) return `${Math.round(minutes / 60)}h`;
  return `${minutes}m`;
}
/** Compact one-line text for status segments, e.g. `5h 25% ↻2h · 7d 60% ↻6d`. */
export function providerLimitsSummary(
  limits: ProviderLimits | undefined,
  now: number = Date.now(),
): string {
  if (!limits || limits.windows.length === 0) return "";
  return limits.windows
    .map((window) => {
      const reset = window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt);
      const stale = Number.isFinite(reset) && reset <= now;
      const percent =
        window.usedPercent === null || stale ? "?" : `${Math.round(window.usedPercent)}%`;
      const after = Number.isFinite(reset) && !stale ? ` ↻${span(reset - now)}` : "";
      return `${window.id} ${percent}${after}`;
    })
    .join(" · ");
}

function isoTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}
function bounded(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}
const SLUG = /^[a-z0-9][a-z0-9:._-]{0,63}$/u;
const STATUSES: readonly string[] = ["ok", "warning", "exhausted", "unknown"];
const SOURCES: readonly string[] = [
  "response-headers",
  "usage-endpoint",
  "key-endpoint",
  "rate-limit-error",
];

/** Validates an untrusted record (for example one received over RPC); undefined when invalid. */
export function parseProviderLimits(value: unknown): ProviderLimits | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const windows = raw["windows"];
  const spend = raw["spend"] as Record<string, unknown> | null;
  if (
    Object.keys(raw).length !== 9 ||
    typeof raw["provider"] !== "string" ||
    typeof raw["accountId"] !== "string" ||
    !["subscription", "API billing"].includes(String(raw["billing"])) ||
    (raw["plan"] !== null && typeof raw["plan"] !== "string") ||
    !isoTime(raw["observedAt"]) ||
    !SOURCES.includes(String(raw["source"])) ||
    !Array.isArray(windows) ||
    windows.length > 16 ||
    (raw["blockedUntil"] !== null && !isoTime(raw["blockedUntil"])) ||
    (spend !== null &&
      (typeof spend !== "object" ||
        !bounded(spend["used"], 0, 1e12) ||
        (spend["limit"] !== null && !bounded(spend["limit"], 0, 1e12)) ||
        typeof spend["unit"] !== "string"))
  )
    return undefined;
  const seen = new Set<string>();
  for (const window of windows as Record<string, unknown>[]) {
    if (
      !window ||
      typeof window !== "object" ||
      Object.keys(window).length !== 6 ||
      typeof window["id"] !== "string" ||
      !SLUG.test(window["id"]) ||
      seen.has(window["id"]) ||
      typeof window["label"] !== "string" ||
      window["label"].length > 64 ||
      (window["usedPercent"] !== null && !bounded(window["usedPercent"], 0, 100)) ||
      (window["resetsAt"] !== null && !isoTime(window["resetsAt"])) ||
      (window["windowMinutes"] !== null && !bounded(window["windowMinutes"], 1, 525_600)) ||
      !STATUSES.includes(String(window["status"]))
    )
      return undefined;
    seen.add(window["id"]);
  }
  return structuredClone(value) as ProviderLimits;
}
