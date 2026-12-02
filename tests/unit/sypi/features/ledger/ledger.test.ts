import { describe, expect, it } from "vitest";
import { parseLedger } from "../../../../../apps/sypi/src/features/ledger/ledger.ts";

const day = (requests: number, messages: number) => ({
  models: { "responses\0big": { provider: "responses", model: "big", requests } },
  tools: { bash: { calls: 2, failures: 1 } },
  messages,
  sessions: ["s"],
});

describe("ledger storage", () => {
  it("drops request tallies and read marks of a ledger that dated requests by sight", () => {
    const old = JSON.stringify({
      version: 1,
      days: { "2026-11-20": day(3, 4), undated: day(9, 0) },
      sessions: { s: { high: "5", low: "1", end: true } },
    });
    const ledger = parseLedger(old);
    expect(ledger.version).toBe(2);
    expect(ledger.sessions).toEqual({});
    expect(ledger.days["undated"]).toBeUndefined();
    expect(ledger.days["2026-11-20"]).toMatchObject({
      models: {},
      messages: 4,
      tools: { bash: { calls: 2, failures: 1 } },
    });
  });

  it("keeps a current ledger as it is and reads anything else as empty", () => {
    const current = { version: 2, days: { "2026-11-20": day(1, 1) }, sessions: {} };
    expect(parseLedger(JSON.stringify(current))).toEqual(current);
    expect(parseLedger("{").days).toEqual({});
    expect(parseLedger(JSON.stringify({ version: 3, days: {} })).days).toEqual({});
  });
});
