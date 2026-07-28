import { describe, expect, it } from "vitest";
import { decideStaleness, runStalenessProbe, STALENESS_THRESHOLD_DAYS } from "./staleness.ts";
import type { UpstreamWatchState } from "./state.ts";

const NOW = Date.parse("2026-07-28T09:00:00Z");
const DAY_MS = 86_400_000;

function stateAt(daysAgo: number): UpstreamWatchState {
  return {
    lastReviewedVersion: "0.82.1",
    lastReviewedAt: new Date(NOW - daysAgo * DAY_MS).toISOString(),
    sourceRepo: "earendil-works/pi",
    cadenceCron: "0 9 * * 1",
  };
}

describe("decideStaleness", () => {
  it("is overdue with no recorded state at all", () => {
    const decision = decideStaleness(undefined, NOW);
    expect(decision.overdue).toBe(true);
    expect(decision.banner).toContain("never run");
  });

  it("stays quiet within the threshold", () => {
    const decision = decideStaleness(stateAt(STALENESS_THRESHOLD_DAYS), NOW);
    expect(decision.overdue).toBe(false);
    expect(decision.banner).toBeUndefined();
  });

  it("warns once past the threshold", () => {
    const decision = decideStaleness(stateAt(STALENESS_THRESHOLD_DAYS + 2), NOW);
    expect(decision.overdue).toBe(true);
    expect(decision.banner).toBe("upstream review overdue (last: 0.82.1, 12d ago)");
  });

  it("respects a custom threshold", () => {
    expect(decideStaleness(stateAt(3), NOW, 2).overdue).toBe(true);
    expect(decideStaleness(stateAt(1), NOW, 2).overdue).toBe(false);
  });

  it("treats an unparseable timestamp as overdue rather than silently passing", () => {
    const decision = decideStaleness({ ...stateAt(0), lastReviewedAt: "not-a-date" }, NOW);
    expect(decision.overdue).toBe(true);
    expect(decision.banner).toContain("timestamp unreadable");
  });
});

describe("runStalenessProbe", () => {
  it("notifies exactly on overdue", () => {
    const messages: string[] = [];
    runStalenessProbe(
      (msg) => messages.push(msg),
      NOW,
      () => stateAt(20),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("20d ago");
  });

  it("stays silent when up to date", () => {
    const messages: string[] = [];
    runStalenessProbe(
      (msg) => messages.push(msg),
      NOW,
      () => stateAt(1),
    );
    expect(messages).toHaveLength(0);
  });
});
