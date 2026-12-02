import { expect, test } from "vitest";
import {
  blockedUntil,
  limitStatus,
  parseProviderLimits,
  providerLimitsSummary,
  type ProviderLimits,
  type ProviderLimitWindow,
} from "../../../packages/protocol/src/provider-limits.ts";

const now = Date.parse("2026-11-22T12:00:00Z");
const window = (
  id: string,
  usedPercent: number | null,
  resetsAt: string | null,
): ProviderLimitWindow => ({
  id,
  label: id,
  usedPercent,
  resetsAt,
  windowMinutes: null,
  status: limitStatus(usedPercent),
});
const record = (windows: ProviderLimitWindow[]): ProviderLimits => ({
  provider: "anthropic",
  accountId: "work",
  billing: "subscription",
  plan: null,
  observedAt: new Date(now).toISOString(),
  source: "usage-endpoint",
  windows,
  blockedUntil: blockedUntil(windows, now),
  spend: null,
});

test("status follows the warning threshold, which a caller may change", () => {
  expect([limitStatus(null), limitStatus(10), limitStatus(80), limitStatus(100)]).toEqual([
    "unknown",
    "ok",
    "warning",
    "exhausted",
  ]);
  expect(limitStatus(60, 50)).toBe("warning");
});

test("blockedUntil waits for the last exhausted account window and ignores scoped or past ones", () => {
  const windows = [
    window("5h", 100, "2026-11-22T14:00:00Z"),
    window("7d", 100, "2026-11-25T00:00:00Z"),
    window("7d:opus", 100, "2026-12-30T00:00:00Z"),
    window("old", 100, "2026-11-22T11:00:00Z"),
    window("monthly", 100, null),
    window("ok", 20, "2026-12-31T00:00:00Z"),
  ];
  expect(blockedUntil(windows, now)).toBe("2026-11-25T00:00:00.000Z");
  expect(blockedUntil([window("5h", 50, "2026-11-22T14:00:00Z")], now)).toBeNull();
});

test("summary shows percent and time to reset, withholding a percent whose reset has passed", () => {
  const limits = record([
    window("5h", 25.4, "2026-11-22T14:10:00Z"),
    window("7d", 60, "2026-11-28T12:00:00Z"),
  ]);
  expect(providerLimitsSummary(limits, now)).toBe("5h 25% ↻2h · 7d 60% ↻6d");
  expect(providerLimitsSummary(limits, now + 3 * 3_600_000)).toBe("5h ? · 7d 60% ↻6d");
  expect(providerLimitsSummary(undefined, now)).toBe("");
});

test("parse accepts a built record and rejects malformed or duplicate windows", () => {
  const good = record([window("5h", 25, "2026-11-22T14:00:00Z")]);
  expect(parseProviderLimits(good)).toEqual(good);
  expect(parseProviderLimits({ ...good, extra: 1 })).toBeUndefined();
  expect(parseProviderLimits({ ...good, source: "guess" })).toBeUndefined();
  expect(
    parseProviderLimits({ ...good, windows: [good.windows[0], good.windows[0]] }),
  ).toBeUndefined();
  expect(
    parseProviderLimits({ ...good, windows: [{ ...good.windows[0], usedPercent: 101 }] }),
  ).toBeUndefined();
  expect(parseProviderLimits("nope")).toBeUndefined();
});
