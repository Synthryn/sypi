import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import type { Scenario } from "@sytui/spec";
import {
  loadScenario,
  minimizeScenario,
  type ScenarioRunnerError,
  type ScenarioRunnerResult,
} from "../src/index.ts";

const scenarioCase = canonicalValues.cases.find((entry) => entry.id === "scenario");
if (scenarioCase === undefined) throw new Error("canonical scenario fixture is missing");
const loaded = requireSuccess(loadScenario(scenarioCase.value));
const firstEvent = loaded.value.events.at(0);
if (firstEvent === undefined) throw new Error("scenario fixture has no first event");
const failurePredicate = (scenario: Scenario): boolean =>
  scenario.events.some((event) => event.kind === "fault");

const failureScenario: Scenario = {
  ...loaded.value,
  expectedOutcome: "desynchronized",
  events: [
    firstEvent,
    {
      kind: "fault",
      sequence: "2",
      virtualTimeMicros: "1",
      faultId: "writer-fault",
      boundary: "writer",
      atOffset: 0,
    },
    {
      kind: "close",
      sequence: "3",
      virtualTimeMicros: "2",
      reason: "failure",
    },
  ],
};

describe("SyTUI scenario minimizer", () => {
  it("removes irrelevant events while preserving the failure predicate", () => {
    const result = requireSuccess(minimizeScenario(failureScenario, failurePredicate));

    expect(result.predicatePreserved).toBe(true);
    expect(result.minimizedEventCount).toBe(1);
    expect(result.minimizedScenario.events[0]?.kind).toBe("fault");
    expect(result.evaluations).toBeLessThanOrEqual(256);
    expect(result.budgetExhausted).toBe(false);
  });

  it("is deterministic and reports a bounded evaluation stop", () => {
    const first = requireSuccess(
      minimizeScenario(failureScenario, failurePredicate, { maxEvaluations: 1 }),
    );
    const second = requireSuccess(
      minimizeScenario(failureScenario, failurePredicate, { maxEvaluations: 1 }),
    );

    expect(first.minimizedScenarioHash).toBe(second.minimizedScenarioHash);
    expect(first.evaluations).toBe(1);
    expect(first.budgetExhausted).toBe(true);
    expect(first.minimizedScenario.events).toEqual(second.minimizedScenario.events);
  });

  it("rejects a predicate that does not identify the original failure", () => {
    const result = minimizeScenario(failureScenario, () => false);

    expect(requireError(result)).toMatchObject({
      code: "SYTUI_SCENARIO_INVALID",
      operation: "scenario.minimize",
      redacted: true,
    });
  });
});

function requireError<Value>(result: ScenarioRunnerResult<Value>): ScenarioRunnerError {
  if (result.ok) throw new Error("expected a scenario runner failure");
  return result.error;
}

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
