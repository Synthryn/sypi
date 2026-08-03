import { describe, expect, it } from "vitest";
import { visibleWidth } from "@synthryn/sypi-tui";
import {
  clampUsageLines,
  fillUsageMeter,
  padUsageLabel,
  remainingUsageMs,
  usageSurfaceFromSnapshot,
  usageThresholdColor,
  usageBoardRowBudget,
  usageProviderSummary,
  usageWindowLabel,
} from "../src/core/usage-surface.ts";

describe("usage surface", () => {
  it("adapts host snapshots without exposing ledger storage", () => {
    const surface = usageSurfaceFromSnapshot({
      providers: [
        {
          id: "provider",
          label: "Provider",
          observedAt: 10,
          blockedUntil: 20,
          items: [],
        },
      ],
      warnAt: 75,
      criticalAt: 90,
      freshnessMs: 600_000,
    });

    expect(surface).toEqual({
      rows: [
        {
          id: "provider",
          label: "Provider",
          icon: "",
          observedAt: 10,
          blockedUntil: 20,
          items: [],
        },
      ],
      thresholds: { warn: 75, critical: 90 },
      freshnessMs: 600_000,
    });
  });

  it("keeps display vocabulary consistent across boards", () => {
    expect(usageWindowLabel("fiveHour")).toBe("5h");
    expect(usageWindowLabel("custom")).toBe("custom");
    expect(remainingUsageMs(120, 100)).toBe(20);
    expect(remainingUsageMs(100, 100)).toBeUndefined();
    expect(usageThresholdColor(90, { warn: 75, critical: 90 })).toBe("error");
    expect(fillUsageMeter(0.5, 4)).toBe("▓▓░░");
    expect(padUsageLabel("5h", 4)).toBe("5h  ");
    expect(visibleWidth(clampUsageLines(["five hours"], 5)[0] ?? "")).toBe(5);
    expect(usageBoardRowBudget(1)).toBe(3);
    expect(usageBoardRowBudget(undefined)).toBe(12);
  });

  it("formats one provider without exposing ledger details", () => {
    const snapshot = {
      providers: [
        {
          id: "anthropic",
          label: "Anthropic",
          observedAt: 10,
          items: [
            {
              kind: "window" as const,
              name: "fiveHour",
              utilization: 42,
              peakUtilization: 42,
              rollovers: 0,
              stale: false,
              expired: false,
            },
          ],
        },
      ],
      warnAt: 75,
      criticalAt: 90,
      freshnessMs: 600_000,
    };
    expect(usageProviderSummary(snapshot, "anthropic")).toBe("Anthropic 5h 42%");
    expect(usageProviderSummary(snapshot, "unknown")).toBeUndefined();
  });
});
