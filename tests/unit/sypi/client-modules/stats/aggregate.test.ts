import { describe, expect, it } from "vitest";
import {
  aggregate,
  rangeDays,
} from "../../../../../apps/sypi/src/client-modules/stats/aggregate.ts";
import {
  addMessage,
  addRequest,
  addTool,
  emptyLedger,
  UNDATED,
  type RequestRow,
} from "../../../../../apps/sypi/src/features/ledger/ledger.ts";

const NOW = Date.UTC(2026, 10, 20, 12);
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  provider: "responses",
  model: "big",
  input: 100,
  output: 10,
  cached: 40,
  cost: 0.5,
  ...over,
});

describe("aggregation", () => {
  it("windows the range by calendar days and zero-fills quiet days", () => {
    expect(rangeDays(NOW, 3, true)).toEqual(["2026-11-18", "2026-11-19", "2026-11-20"]);
    const ledger = emptyLedger();
    addRequest(ledger, "2026-11-20", "s1", row());
    addRequest(ledger, "2026-11-01", "s2", row({ input: 1000 }));
    const week = aggregate(ledger, { now: NOW, days: 7, utc: true });
    expect(week.days).toHaveLength(7);
    expect(week.days.at(-1)).toMatchObject({ day: "2026-11-20", tokens: 110, requests: 1 });
    expect(week.days[0]).toMatchObject({ tokens: 0, requests: 0 });
    expect(week.requests).toBe(1);
    const month = aggregate(ledger, { now: NOW, days: 30, utc: true });
    expect(month).toMatchObject({ requests: 2, input: 1100, sessions: 2 });
  });

  it("sums by model, ranks by tokens and marks partial cost", () => {
    const ledger = emptyLedger();
    addRequest(ledger, "2026-11-19", "s", row());
    addRequest(ledger, "2026-11-20", "s", row({ cost: null }));
    addRequest(ledger, "2026-11-20", "s", row({ model: "small", input: 5, output: 5, cost: 1 }));
    const report = aggregate(ledger, { now: NOW, days: 7, utc: true });
    expect(report.models.map((m) => [m.model, m.requests, m.tokens])).toEqual([
      ["big", 2, 220],
      ["small", 1, 10],
    ]);
    expect(report.models[0]).toMatchObject({ cost: 0.5, costPartial: true });
    expect(report.models[1]).toMatchObject({ cost: 1, costPartial: false });
    expect(report.cost).toBe(1.5);
    expect(report.costPartial).toBe(true);
  });

  it("reports the cache hit share of input and no cost when none was reported", () => {
    const ledger = emptyLedger();
    addRequest(ledger, "2026-11-20", "s", row({ cost: null, input: 200, cached: 50 }));
    const report = aggregate(ledger, { now: NOW, days: 7, utc: true });
    expect(report.cacheHit).toBe(0.25);
    expect(report.cost).toBeNull();
    expect(aggregate(emptyLedger(), { now: NOW, days: 7, utc: true }).cacheHit).toBeNull();
  });

  it("counts distinct sessions, messages and tool failures, and leaves undated requests out", () => {
    const ledger = emptyLedger();
    addMessage(ledger, "2026-11-19", "s1");
    addMessage(ledger, "2026-11-20", "s1");
    addMessage(ledger, "2026-11-20", "s2");
    addTool(ledger, "2026-11-20", "s1", "bash", true);
    addTool(ledger, "2026-11-20", "s1", "bash", false);
    addTool(ledger, "2026-11-19", "s1", "read", true);
    addRequest(ledger, UNDATED, "old", row());
    const report = aggregate(ledger, { now: NOW, days: 7, utc: true });
    expect(report.sessions).toBe(2);
    expect(report.messages).toBe(3);
    expect(report.days.map((d) => d.sessions).slice(-2)).toEqual([1, 2]);
    expect(report.tools).toEqual([
      { name: "bash", calls: 2, failures: 1 },
      { name: "read", calls: 1, failures: 0 },
    ]);
    expect(report.requests).toBe(0);
    expect(report.undated).toBe(1);
  });
});
