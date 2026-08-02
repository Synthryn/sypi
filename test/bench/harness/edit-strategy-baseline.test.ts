import { describe, expect, it } from "vitest";
import { EDIT_STRATEGIES, editStrategyReceipt } from "./edit-strategy-baseline.ts";

describe("edit strategy local baseline receipt", () => {
  it("requires the same frozen corpus and all four strategy slots", () => {
    const corpus = { schemaVersion: 1, cases: [{ id: "one" }] };
    const receipt = editStrategyReceipt(
      corpus,
      EDIT_STRATEGIES.map((strategy) => ({ strategy, cases: 1, success: 1, exact: 1, calls: 1 })),
    );
    expect(receipt.localOnly).toBe(true);
    expect(receipt.strategies.map((entry) => entry.strategy)).toEqual(EDIT_STRATEGIES);
    expect(() => editStrategyReceipt(corpus, receipt.strategies.slice(1))).toThrow(
      /every strategy/u,
    );
  });
});
