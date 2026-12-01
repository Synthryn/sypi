import { isRecord } from "./value-guards.ts";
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
  if (!isRecord(value)) return undefined;
  const raw = value;
  if (
    Object.keys(raw).length !== 2 ||
    typeof raw["observedAt"] !== "string" ||
    !Number.isFinite(Date.parse(raw["observedAt"])) ||
    !Array.isArray(raw["windows"]) ||
    raw["windows"].length > 4
  )
    return undefined;
  const seen = new Set<string>();
  for (const window of raw["windows"]) {
    if (
      !isRecord(window) ||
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
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- every field was checked above
  return structuredClone(value) as unknown as SubscriptionUsage;
}
/** A window whose reset time has passed no longer describes current usage, so its percent is withheld. */
export function subscriptionUsageText(
  usage: SubscriptionUsage | undefined,
  now: number = Date.now(),
): string {
  return usage?.windows.length
    ? `Subscription usage · UNVERIFIED-OFFLINE · stale snapshot; age ${Math.max(0, Math.floor((now - Date.parse(usage.observedAt)) / 1000))} s · observed ${usage.observedAt}: ${usage.windows
        .map((window) => {
          const minutes =
            window.windowMinutes === null ? "" : `; window ${window.windowMinutes} min`;
          if (Date.parse(window.resetsAt) <= now)
            return `${window.name}: reset ${window.resetsAt} has passed; current usage unknown until a new observation${minutes}`;
          const used =
            window.usedPercent === null ? "utilization unavailable" : `${window.usedPercent}% used`;
          return `${window.name}: ${used}; reset ${window.resetsAt}${minutes}`;
        })
        .join(" · ")}`
    : "Subscription usage unavailable · no timestamped quota reported (not inferred from tokens).";
}
