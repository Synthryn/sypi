import { describe, expect, it } from "vitest";
import {
  decideStaleness,
  runStalenessProbe,
  STALENESS_THRESHOLD_DAYS,
  type IdentityDriftState,
} from "./state.ts";

const NOW = Date.parse("2026-07-29T00:00:00.000Z");
const DAY_MS = 86_400_000;

function state(overrides: Partial<IdentityDriftState> = {}): IdentityDriftState {
  return {
    lastCheckedAt: new Date(NOW).toISOString(),
    driftCount: 0,
    uncheckedCount: 0,
    cadenceCron: "0 10 * * 1",
    ...overrides,
  };
}

describe("identity-drift staleness", () => {
  it("treats a check that never ran as overdue", () => {
    const decision = decideStaleness(undefined, NOW);
    expect(decision.overdue).toBe(true);
    expect(decision.banner).toContain("never run");
  });

  it("stays silent inside the threshold", () => {
    const recent = state({ lastCheckedAt: new Date(NOW - 3 * DAY_MS).toISOString() });
    expect(decideStaleness(recent, NOW)).toEqual({ overdue: false, banner: undefined });
  });

  it("reports how long a stopped check has been stopped", () => {
    const old = state({
      lastCheckedAt: new Date(NOW - (STALENESS_THRESHOLD_DAYS + 5) * DAY_MS).toISOString(),
    });
    const decision = decideStaleness(old, NOW);
    expect(decision.overdue).toBe(true);
    expect(decision.banner).toContain("15d ago");
  });

  it("treats an unreadable timestamp as overdue rather than fresh", () => {
    expect(decideStaleness(state({ lastCheckedAt: "whenever" }), NOW).overdue).toBe(true);
  });

  it("notifies once on overdue and never on a fresh check", () => {
    const notices: string[] = [];
    const notify = (message: string): void => {
      notices.push(message);
    };

    runStalenessProbe(notify, NOW, () => undefined);
    expect(notices).toHaveLength(1);

    runStalenessProbe(notify, NOW, () => state());
    expect(notices).toHaveLength(1);
  });
});
