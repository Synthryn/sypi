import { expect, it } from "vitest";
import { RollupStore, type CallRecord } from "../../../apps/sypi/src/features/ledger/rollups.ts";

const call = (over: Partial<CallRecord> & Pick<CallRecord, "key">): CallRecord => ({
  day: "2026-11-20",
  finishedAt: Date.UTC(2026, 10, 20, 12),
  model: "big",
  provider: "responses",
  outcome: "completed",
  durationMs: 3000,
  ttftMs: 1000,
  genMs: 2000,
  input: 1000,
  output: 100,
  cached: 0,
  cost: 0.5,
  saved: 0,
  ...over,
});

it("names why each cache miss happened from the session's earlier calls", () => {
  const store = RollupStore.open(":memory:");
  try {
    const T = Date.UTC(2026, 10, 20, 10);
    const add = (key: string, at: number, over: Partial<CallRecord> = {}): void => {
      store.record("p", call({ key, finishedAt: at, ...over }), 100);
    };
    add("s:1", T);
    add("s:2", T + 60_000);
    add("s:3", T + 120_000, { model: "other" });
    add("s:4", T + 120_000 + 10 * 60_000, { model: "other" });
    // Mostly cached, so not a miss; a second session starts over.
    add("s:5", T + 90_000, { cached: 900 });
    add("t:1", T);
    const reasons = (model: string) =>
      Object.fromEntries(
        (store.cache("p", "2026-11-01").find((row) => row.model === model)?.misses ?? []).map(
          (row) => [row.reason, row.count],
        ),
      );
    expect(reasons("big")).toEqual({ first: 2, prefix: 1 });
    expect(reasons("other")).toEqual({ model: 1, ttl: 1 });
  } finally {
    store.close();
  }
});
