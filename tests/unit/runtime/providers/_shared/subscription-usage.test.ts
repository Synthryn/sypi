import { expect, test } from "vitest";
import { readSubscriptionUsage } from "../../../../../packages/runtime/src/providers/_shared/subscription-usage.ts";
import {
  parseSubscriptionUsage,
  subscriptionUsageText,
} from "../../../../../packages/protocol/src/subscription-usage.ts";
const now = Date.parse("2026-10-23T12:00:00Z");
// Synthetic subscription response fixtures; vendor claims remain UNVERIFIED-OFFLINE.
test("timestamped subscription headers report independent windows without token inference", () => {
  const anthropic = readSubscriptionUsage(
    "anthropic",
    new Headers({
      "anthropic-ratelimit-unified-5h-utilization": "0.25",
      "anthropic-ratelimit-unified-5h-reset": "1792760400",
      "anthropic-ratelimit-unified-7d-utilization": "0.6",
      "anthropic-ratelimit-unified-7d-reset": "2026-10-30T12:00:00Z",
    }),
    now,
  );
  expect(anthropic).toEqual({
    observedAt: "2026-10-23T12:00:00.000Z",
    windows: [
      {
        name: "five-hour",
        usedPercent: 25,
        resetsAt: new Date(1792760400000).toISOString(),
        windowMinutes: 300,
      },
      {
        name: "seven-day",
        usedPercent: 60,
        resetsAt: "2026-10-30T12:00:00.000Z",
        windowMinutes: 10080,
      },
    ],
  });
  const codex = readSubscriptionUsage(
    "openai-codex",
    new Headers({
      "x-codex-primary-used-percent": "42",
      "x-codex-primary-reset-after-seconds": "3600",
      "x-codex-primary-window-minutes": "300",
      "x-codex-secondary-used-percent": "17",
      "x-codex-secondary-reset-at": "1792760400",
    }),
    now,
  );
  expect(codex?.windows).toEqual([
    { name: "primary", usedPercent: 42, resetsAt: "2026-10-23T13:00:00.000Z", windowMinutes: 300 },
    {
      name: "secondary",
      usedPercent: 17,
      resetsAt: new Date(1792760400000).toISOString(),
      windowMinutes: null,
    },
  ]);
  expect(parseSubscriptionUsage(codex)).toEqual(codex);
  expect(subscriptionUsageText(codex, now)).toContain("42% used; reset 2026-10-23T13:00:00.000Z");
  const later = subscriptionUsageText(codex, Date.parse("2026-10-23T13:00:00Z"));
  expect(later).toContain(
    "primary: reset 2026-10-23T13:00:00.000Z has passed; current usage unknown",
  );
  expect(later).toContain("secondary: reset 2026-10-23T13:00:00.000Z has passed");
  expect(later).not.toMatch(/% used/u);
  expect(subscriptionUsageText(codex, Date.parse("2026-10-23T12:59:59Z"))).toContain(
    "secondary: 17% used",
  );
});
test("missing malformed and untimestamped quotas are explicitly unavailable", () => {
  for (const provider of ["anthropic", "openai-codex", "responses"]) {
    for (const headers of [
      {},
      { "input-tokens": "100", "output-tokens": "50" },
      { "x-codex-primary-used-percent": "90", "anthropic-ratelimit-unified-5h-utilization": "0.9" },
      { "x-codex-primary-reset-at": "not-a-date", "anthropic-ratelimit-unified-5h-reset": "NaN" },
    ]) {
      expect(readSubscriptionUsage(provider, new Headers(headers), now)).toBeUndefined();
    }
  }
  expect(subscriptionUsageText(undefined)).toContain("unavailable");
  expect(parseSubscriptionUsage({ observedAt: "invalid", windows: [] })).toBeUndefined();
  const malformed = readSubscriptionUsage(
    "openai-codex",
    new Headers({
      "x-codex-primary-used-percent": "101",
      "x-codex-primary-reset-after-seconds": "60",
    }),
    now,
  );
  expect(malformed?.windows[0]?.usedPercent).toBeNull();
  expect(subscriptionUsageText(malformed, now)).toContain("utilization unavailable");
});
