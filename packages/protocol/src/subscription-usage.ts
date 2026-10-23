export interface SubscriptionWindow {
  readonly name: "primary" | "secondary" | "five-hour" | "seven-day";
  readonly usedPercent: number | null;
  readonly resetsAt: string;
  readonly windowMinutes: number | null;
}
export interface SubscriptionUsage {
  readonly observedAt: string;
  readonly windows: readonly SubscriptionWindow[];
}
export function parseSubscriptionUsage(value: unknown): SubscriptionUsage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (
    Object.keys(raw).length !== 2 ||
    typeof raw["observedAt"] !== "string" ||
    !Number.isFinite(Date.parse(raw["observedAt"])) ||
    !Array.isArray(raw["windows"]) ||
    raw["windows"].length > 4
  )
    return undefined;
  const seen = new Set<string>();
  for (const window of raw["windows"] as Record<string, unknown>[]) {
    if (
      !window ||
      typeof window !== "object" ||
      Object.keys(window).length !== 4 ||
      !["primary", "secondary", "five-hour", "seven-day"].includes(String(window["name"])) ||
      seen.has(String(window["name"])) ||
      typeof window["resetsAt"] !== "string" ||
      !Number.isFinite(Date.parse(window["resetsAt"])) ||
      (window["usedPercent"] !== null &&
        (typeof window["usedPercent"] !== "number" ||
          !Number.isFinite(window["usedPercent"]) ||
          window["usedPercent"] < 0 ||
          window["usedPercent"] > 100)) ||
      (window["windowMinutes"] !== null &&
        (typeof window["windowMinutes"] !== "number" ||
          !Number.isSafeInteger(window["windowMinutes"]) ||
          window["windowMinutes"] <= 0))
    )
      return undefined;
    seen.add(String(window["name"]));
  }
  return structuredClone(value) as SubscriptionUsage;
}
export function subscriptionUsageText(usage: SubscriptionUsage | undefined): string {
  return usage?.windows.length
    ? `Subscription usage · UNVERIFIED-OFFLINE · observed ${usage.observedAt}: ${usage.windows.map((window) => `${window.name}: ${window.usedPercent === null ? "utilization unavailable" : `${window.usedPercent}% used`}; reset ${window.resetsAt}${window.windowMinutes === null ? "" : `; window ${window.windowMinutes} min`}`).join(" · ")}`
    : "Subscription usage unavailable · no timestamped quota reported (not inferred from tokens).";
}
