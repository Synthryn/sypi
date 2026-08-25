import { describe, expect, it, vi } from "vitest";
import { createUsageSnapshotReader, type UsageSnapshot } from "../src/core/usage-snapshot.ts";

const SNAPSHOT: UsageSnapshot = {
  providers: [
    {
      id: "provider",
      label: "Provider",
      observedAt: 10,
      items: [],
    },
  ],
  warnAt: 75,
  criticalAt: 90,
  freshnessMs: 600_000,
};

describe("createUsageSnapshotReader", () => {
  it("does not require a ledger, credential, or network provider", async () => {
    const reader = createUsageSnapshotReader();
    expect(await reader()).toEqual({
      providers: [],
      warnAt: 75,
      criticalAt: 90,
      freshnessMs: 600_000,
    });
  });

  it("reads injected durable ledger without refreshing providers by default", async () => {
    const refresh = vi.fn<() => Promise<void>>(async () => {});
    const readSnapshot = vi.fn<() => Promise<UsageSnapshot>>(async () => SNAPSHOT);
    const reader = createUsageSnapshotReader({
      ledger: { readSnapshot },
      providers: [{ refresh }],
    });

    expect(await reader()).toBe(SNAPSHOT);
    expect(refresh).not.toHaveBeenCalled();
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it("refreshes every injected provider before reading its durable ledger", async () => {
    const calls: string[] = [];
    const reader = createUsageSnapshotReader({
      ledger: {
        readSnapshot: async (): Promise<UsageSnapshot> => {
          calls.push("ledger");
          return SNAPSHOT;
        },
      },
      providers: [
        {
          refresh: async (): Promise<void> => {
            calls.push("first");
          },
        },
        {
          refresh: async (): Promise<void> => {
            calls.push("second");
          },
        },
      ],
    });

    await reader({ refresh: true });
    expect(calls).toEqual(["first", "second", "ledger"]);
  });
});
