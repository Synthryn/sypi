import { expect, it } from "vitest";
import { summarizeTaskCosts } from "../../../bench/measurement.ts";

it("accounts for failed attempts in total task cost", () => {
  const known = summarizeTaskCosts([
    {
      outcome: "success",
      attempts: [
        { outcome: "failure", cost: { status: "known", usd: 0.2 } },
        { outcome: "success", cost: { status: "known", usd: 0.3 } },
      ],
    },
    {
      outcome: "failure",
      attempts: [{ outcome: "failure", cost: { status: "known", usd: 0.5 } }],
    },
  ]);

  expect(known).toEqual({
    tasks: { total: 2, successful: 1, failed: 1 },
    attempts: { total: 3, successful: 1, failed: 2 },
    totalCost: { status: "known", usd: 1 },
    costPerSuccessfulTask: { status: "known", usd: 1 },
  });

  const unknown = summarizeTaskCosts([
    {
      outcome: "success",
      attempts: [
        { outcome: "failure", cost: { status: "known", usd: 0.25 } },
        { outcome: "success", cost: { status: "unknown", reason: "subscription" } },
      ],
    },
    {
      outcome: "failure",
      attempts: [{ outcome: "failure", cost: { status: "unknown", reason: "usage" } }],
    },
    {
      outcome: "failure",
      attempts: [{ outcome: "failure", cost: { status: "unknown", reason: "pricing" } }],
    },
  ]);
  expect(unknown.tasks).toEqual({ total: 3, successful: 1, failed: 2 });
  expect(unknown.attempts).toEqual({ total: 4, successful: 1, failed: 3 });
  expect(unknown.totalCost).toEqual({
    status: "unknown",
    knownSubtotalUsd: 0.25,
    unknownAttempts: { subscription: 1, usage: 1, pricing: 1 },
  });
  expect(unknown.costPerSuccessfulTask).toEqual({ status: "unknown", reason: "task-cost-unknown" });

  const noSuccess = summarizeTaskCosts([
    {
      outcome: "failure",
      attempts: [{ outcome: "failure", cost: { status: "known", usd: 0.5 } }],
    },
  ]);
  expect(noSuccess.totalCost).toEqual({ status: "known", usd: 0.5 });
  expect(noSuccess.costPerSuccessfulTask).toEqual({
    status: "unknown",
    reason: "no-successful-tasks",
  });
});
