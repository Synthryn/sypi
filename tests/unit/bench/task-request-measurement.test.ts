import { expect, it } from "vitest";
import {
  createTaskCostFixture,
  summarizeTaskRequests,
} from "../../../bench/task-request-measurement.mjs";

it("counts failed and auxiliary fixture requests exactly once across replay", async () => {
  const fixture = createTaskCostFixture();
  const responses: unknown[] = [];
  for (const round of [1, 2])
    await fixture.respond(round, (usage: unknown) => {
      responses.push(usage);
    });
  expect(responses).toEqual([
    { input_tokens: 23, output_tokens: 7 },
    { input_tokens: 101, output_tokens: 7 },
  ]);
  expect(fixture.requests.map((request: { id: string }) => request.id)).toEqual([
    "read",
    "continuation-failed",
    "diagnostic-summary",
    "continuation-retry",
  ]);
  const failed = fixture.requests[1];
  const auxiliary = fixture.requests[2];
  if (!failed || !auxiliary) throw new Error("fixture requests missing");
  const replay = [...fixture.requests, failed, auxiliary];
  expect(summarizeTaskRequests(replay, "success")).toEqual({
    requests: 4,
    failed: 1,
    auxiliary: 1,
    retries: 1,
    inputTokens: 154,
    outputTokens: 22,
    outcome: "success",
    monetaryCost: "unknown",
  });
  expect(summarizeTaskRequests(fixture.requests.slice(0, 2), "failure")).toEqual({
    requests: 2,
    failed: 1,
    auxiliary: 0,
    retries: 0,
    inputTokens: 36,
    outputTokens: 10,
    outcome: "failure",
    monetaryCost: "unknown",
  });
  expect(() =>
    summarizeTaskRequests([...fixture.requests, { ...failed, inputTokens: 999 }], "success"),
  ).toThrow("conflicting request replay");
});
