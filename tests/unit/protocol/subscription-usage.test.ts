import { expect, it } from "vitest";
import {
  subscriptionUsageText,
  type SubscriptionUsage,
} from "../../../packages/protocol/src/subscription-usage.ts";

it("retained observations age and withhold expired percentages without changing observation time", () => {
  const usage: SubscriptionUsage = {
    observedAt: "2026-10-29T10:00:00.000Z",
    windows: [
      {
        name: "five-hour",
        usedPercent: 42,
        resetsAt: "2026-10-29T15:00:00.000Z",
        windowMinutes: 300,
      },
    ],
  };
  const before = subscriptionUsageText(usage, Date.parse("2026-10-29T10:02:00.000Z"));
  expect(before).toContain("age 120 s");
  expect(before).toContain("42% used");
  const after = subscriptionUsageText(usage, Date.parse("2026-10-29T15:01:00.000Z"));
  expect(after).toContain("age 18060 s");
  expect(after).toContain("reset 2026-10-29T15:00:00.000Z has passed");
  expect(after).toContain("current usage unknown until a new observation");
  expect(after).not.toContain("42% used");
  expect(after).toContain(`observed ${usage.observedAt}`);
  expect(usage.observedAt).toBe("2026-10-29T10:00:00.000Z");
});
