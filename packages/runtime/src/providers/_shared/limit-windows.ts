import {
  blockedUntil,
  limitStatus,
  type ProviderLimitSource,
  type ProviderLimits,
  type ProviderLimitWindow,
  type ProviderSpend,
} from "../../../../protocol/src/provider-limits.ts";

export function limitWindow(
  id: string,
  label: string,
  usedPercent: number | null,
  resetsAtMs: number | null,
  windowMinutes: number | null,
  warnAt?: number,
): ProviderLimitWindow {
  const percent =
    usedPercent === null || !Number.isFinite(usedPercent)
      ? null
      : Math.min(100, Math.max(0, usedPercent));
  const reset =
    resetsAtMs !== null && Number.isFinite(resetsAtMs) && resetsAtMs > 0 && resetsAtMs <= 8.64e15
      ? new Date(resetsAtMs).toISOString()
      : null;
  return {
    id,
    label,
    usedPercent: percent,
    resetsAt: reset,
    windowMinutes:
      windowMinutes !== null && Number.isSafeInteger(windowMinutes) && windowMinutes > 0
        ? windowMinutes
        : null,
    status: limitStatus(percent, warnAt),
  };
}

export function buildLimits(input: {
  provider: string;
  accountId: string;
  billing: ProviderLimits["billing"];
  source: ProviderLimitSource;
  windows: readonly ProviderLimitWindow[];
  now: number;
  plan?: string | null;
  spend?: ProviderSpend | null;
}): ProviderLimits {
  return {
    provider: input.provider,
    accountId: input.accountId,
    billing: input.billing,
    plan: input.plan ?? null,
    observedAt: new Date(input.now).toISOString(),
    source: input.source,
    windows: input.windows,
    blockedUntil: blockedUntil(input.windows, input.now),
    spend: input.spend ?? null,
  };
}

export function finiteNumber(value: unknown): number | null {
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/u.test(value)) return Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
export function isoMillis(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** A model name as the id part of its scoped window. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);
}
