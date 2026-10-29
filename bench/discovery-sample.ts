import assert from "node:assert/strict";
import type { summarizeTaskCosts as SummarizeTaskCosts } from "./measurement.ts";

// Offline matched task: real runtime requests, scripted responses, no provider billing.
export const discoveryFixture = Object.freeze({
  task: "Use the MCP lookup tool to read its protocol revision, then report it.",
  tools: ["lookup", "weather", "calendar", "inventory", "notes", "status", "search", "archive"],
});

export async function runDiscoveryComparison<
  T extends {
    outcome: "success" | "failure";
    retries: number;
    discoveryCalls: number;
    totalRequests: number;
  },
>(
  runStrategy: (
    strategy: "all" | "pinned" | "on-demand",
    fixture: typeof discoveryFixture,
  ) => Promise<T>,
  summarizeTaskCosts: typeof SummarizeTaskCosts,
) {
  const results = [];
  for (const strategy of ["all", "pinned", "on-demand"] as const) {
    const result = await runStrategy(strategy, discoveryFixture);
    assert.equal(result.outcome, "success");
    assert.equal(result.retries, 0);
    assert.equal(result.discoveryCalls, strategy === "on-demand" ? 1 : 0);
    assert.equal(result.totalRequests, strategy === "on-demand" ? 3 : 2);
    results.push({
      strategy,
      ...result,
      cost: summarizeTaskCosts([
        {
          outcome: result.outcome,
          attempts: [{ outcome: result.outcome, cost: { status: "unknown", reason: "pricing" } }],
        },
      ]),
    });
  }
  return {
    basis: "offline fixture measurements; not real-provider cost",
    fixture: discoveryFixture,
    results,
  };
}
