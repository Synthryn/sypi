import { afterEach, describe, expect, it } from "vitest";
import {
  RollupStore,
  floorDay,
  percentiles,
  tokensPerSecond,
  type CallRecord,
} from "../../../../../apps/sypi/src/features/ledger/rollups.ts";
import { callRecord } from "../../../../../apps/sypi/src/client-modules/stats/sync.ts";
import { callOf } from "./harness.ts";

const stores: RollupStore[] = [];
const open = (): RollupStore => {
  const store = RollupStore.open(":memory:");
  stores.push(store);
  return store;
};
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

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
  cached: 400,
  cost: 0.5,
  saved: 0.002,
  ...over,
});

describe("metric computation", () => {
  it("takes time to first token and generation time from the recorded timings", () => {
    const t0 = 1_000_000;
    const timed = {
      ...callOf("responses", { inputTokens: 1000, outputTokens: 100 }, null, t0 + 3000),
      startedAt: t0,
      firstTokenAt: t0 + 1000,
    };
    const record = callRecord(timed, "big", "s", true, { price: () => null, cacheReadShare: 0.1 });
    expect(record).toMatchObject({ durationMs: 3000, ttftMs: 1000, genMs: 2000 });
    // 100 tokens over the 2 s after the first token.
    expect(tokensPerSecond(record?.output ?? null, record?.genMs ?? null)).toBe(50);
  });

  it("has no first-token time for an answer that never streamed, and none for an untimed call", () => {
    const t0 = 1_000_000;
    const unstreamed = { ...callOf("responses", {}, null, t0 + 500), startedAt: t0 };
    expect(
      callRecord(unstreamed, "m", "s", true, { price: () => null, cacheReadShare: 0 }),
    ).toMatchObject({ durationMs: 500, ttftMs: null, genMs: null });
    const untimed = callOf("responses", {}, null, t0);
    expect(
      callRecord(untimed, "m", "s", true, { price: () => null, cacheReadShare: 0 }),
    ).toMatchObject({ durationMs: null, ttftMs: null });
    // A call with no finish time cannot be dated, so it has no record.
    expect(
      callRecord(callOf("responses", {}), "m", "s", true, { price: () => null, cacheReadShare: 0 }),
    ).toBeUndefined();
  });

  it("prices cache savings from usage: cached input at the part of the price it does not cost", () => {
    const usage = callOf(
      "responses",
      { inputTokens: 2_000_000, cachedInputTokens: 1_000_000 },
      null,
      5,
    );
    // $3 per million input; reads cost 10%: 1M cached tokens save $2.70.
    const priced = callRecord(usage, "big", "s", true, { price: () => 3, cacheReadShare: 0.1 });
    expect(priced?.saved).toBeCloseTo(2.7, 10);
    // The same usage on a model with no price saves nothing it can state.
    expect(
      callRecord(usage, "big", "s", true, { price: () => null, cacheReadShare: 0.1 })?.saved,
    ).toBeNull();
  });

  it("computes nearest-rank percentiles and refuses empty or zero-length windows", () => {
    expect(percentiles([5, 1, 3, 2, 4, 9, 7, 8, 6, 10])).toEqual({ n: 10, p50: 5, p90: 9 });
    expect(percentiles([])).toBeNull();
    expect(tokensPerSecond(100, 0)).toBeNull();
    expect(tokensPerSecond(null, 1000)).toBeNull();
    expect(tokensPerSecond(0, 1000)).toBeNull();
  });
});

describe("rollups", () => {
  it("adds calls up per day and model, and reads ranges by their first day", () => {
    const store = open();
    store.record("p", call({ key: "a", day: "2026-11-19", model: "big" }), 100);
    store.record("p", call({ key: "b", day: "2026-11-20", model: "big", cached: 600 }), 100);
    store.record(
      "p",
      call({ key: "c", day: "2026-11-20", model: "small", cached: 0, saved: null }),
      100,
    );
    const all = store.cache("p", "2026-11-01");
    expect(all.find((row) => row.model === "big")).toMatchObject({ input: 2000, cached: 1000 });
    expect(all.find((row) => row.model === "small")).toMatchObject({ cached: 0, saved: null });
    // Only today: yesterday's call is outside the range.
    expect(store.cache("p", "2026-11-20").find((row) => row.model === "big")?.cached).toBe(600);
  });

  it("counts a call once however often it is read again", () => {
    const store = open();
    expect(store.record("p", call({ key: "a" }), 100)).toBe(true);
    expect(store.record("p", call({ key: "a" }), 100)).toBe(false);
    expect(store.cache("p", "2026-11-01")[0]?.input).toBe(1000);
    expect(store.traces("p", 10)).toHaveLength(1);
  });

  it("keeps one profile's figures out of another's views, though calls share keys", () => {
    const store = open();
    store.record("work", call({ key: "a", outcome: "failed", ttftMs: null }), 100);
    store.record("home", call({ key: "a", cached: 50 }), 100);
    expect(store.errors("work", "2026-11-01")).toHaveLength(1);
    expect(store.errors("home", "2026-11-01")).toHaveLength(0);
    expect(store.cache("home", "2026-11-01")[0]?.cached).toBe(50);
    expect(store.traces("work", 10).map((row) => row.outcome)).toEqual(["failed"]);
    expect(store.speed("work", "2026-11-01").overall.ttft).toBeNull();
    expect(store.speed("home", "2026-11-01").overall.ttft?.n).toBe(1);
    // A profile nothing was recorded for sees nothing.
    expect(store.cache("nobody", "2026-11-01")).toEqual([]);
    // Pruning one profile leaves the other.
    store.prune("work", "2027-01-01");
    expect(store.traces("work", 10)).toEqual([]);
    expect(store.traces("home", 10)).toHaveLength(1);
  });

  it("reports speed from answers that streamed, never from failed or cancelled ones", () => {
    const store = open();
    for (const [key, ttft, gen] of [
      ["a", 100, 1000],
      ["b", 200, 1000],
      ["c", 900, 2000],
    ] as const)
      store.record("p", call({ key, ttftMs: ttft, genMs: gen, output: 100 }), 100);
    store.record(
      "p",
      call({ key: "f", outcome: "failed", ttftMs: 99_999, genMs: 1, output: 1 }),
      100,
    );
    store.record("p", call({ key: "x", outcome: "cancelled", ttftMs: 99_999 }), 100);
    store.record("p", call({ key: "n", ttftMs: null, genMs: null }), 100);
    const report = store.speed("p", "2026-11-01");
    expect(report.overall.ttft).toEqual({ n: 3, p50: 200, p90: 900 });
    expect(report.overall.tps).toEqual({ n: 3, p50: 100, p90: 100 });
    expect(report.models.map((row) => row.model)).toEqual(["big"]);
    // 300 tokens over 4 s of generation.
    expect(report.meanTps).toBe(75);
  });

  it("groups errors by kind and model", () => {
    const store = open();
    store.record("p", call({ key: "a", outcome: "failed" }), 100);
    store.record("p", call({ key: "b", outcome: "failed" }), 100);
    store.record("p", call({ key: "c", outcome: "cancelled" }), 100);
    store.record("p", call({ key: "d" }), 100);
    expect(store.errors("p", "2026-11-01")).toEqual([
      { kind: "failed", provider: "responses", model: "big", count: 2 },
      { kind: "cancelled", provider: "responses", model: "big", count: 1 },
    ]);
  });
});

describe("retention", () => {
  it("keeps only the newest trace rows up to the limit, while rollups keep counting", () => {
    const store = open();
    for (let n = 0; n < 5; n++)
      store.record("p", call({ key: `k${n}`, finishedAt: 1000 + n, output: 10 }), 3);
    expect(store.traces("p", 10).map((row) => row.key)).toEqual(["k4", "k3", "k2"]);
    expect(store.cache("p", "2026-11-01")[0]?.input).toBe(5000);
    // A limit applies per profile.
    store.record("q", call({ key: "k0" }), 3);
    expect(store.traces("q", 10)).toHaveLength(1);
    expect(store.traces("p", 10)).toHaveLength(3);
  });

  it("lists only failures when asked, newest first", () => {
    const store = open();
    store.record("p", call({ key: "a", finishedAt: 1 }), 10);
    store.record("p", call({ key: "b", finishedAt: 2, outcome: "failed" }), 10);
    store.record("p", call({ key: "c", finishedAt: 3, outcome: "cancelled" }), 10);
    store.record("p", call({ key: "d", finishedAt: 4 }), 10);
    expect(store.traces("p", 10, true).map((row) => row.key)).toEqual(["c", "b"]);
    expect(store.traces("p", 1).map((row) => row.key)).toEqual(["d"]);
  });

  it("drops days older than the floor, and floors a kept span ending today", () => {
    const store = open();
    store.record("p", call({ key: "old", day: "2026-10-01", finishedAt: 1 }), 10);
    store.record("p", call({ key: "new", day: "2026-11-20", finishedAt: 2 }), 10);
    expect(floorDay("2026-11-20", 30)).toBe("2026-10-22");
    store.prune("p", floorDay("2026-11-20", 30));
    expect(store.traces("p", 10).map((row) => row.key)).toEqual(["new"]);
    expect(store.cache("p", "2026-01-01")[0]?.input).toBe(1000);
  });
});
