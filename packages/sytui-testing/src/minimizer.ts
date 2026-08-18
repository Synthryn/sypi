import { redactedCauseMetadata, type Scenario } from "@sytui/spec";

import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { loadScenario } from "./scenario.ts";
import type { ScenarioRunnerResult } from "./types.ts";

const DEFAULT_MAX_EVALUATIONS = 256;
const MAX_ALLOWED_EVALUATIONS = 4_096;
const DEFAULT_MAX_PASSES = 32;
const MAX_ALLOWED_PASSES = 256;

export interface ScenarioMinimizerOptions {
  readonly maxEvaluations?: number;
  readonly maxPasses?: number;
  readonly minimumEvents?: number;
}

export type ScenarioFailurePredicate = (scenario: Scenario) => boolean;

export interface ScenarioMinimizationResult {
  readonly originalScenario: Scenario;
  readonly minimizedScenario: Scenario;
  readonly originalScenarioHash: string;
  readonly minimizedScenarioHash: string;
  readonly originalEventCount: number;
  readonly minimizedEventCount: number;
  readonly evaluations: number;
  readonly passes: number;
  readonly budgetExhausted: boolean;
  readonly stopReason:
    | "evaluation-budget"
    | "minimum-events"
    | "pass-budget"
    | "predicate-minimized";
  readonly predicatePreserved: true;
}

export function minimizeScenario(
  input: unknown,
  predicate: ScenarioFailurePredicate,
  options: ScenarioMinimizerOptions = {},
): ScenarioRunnerResult<ScenarioMinimizationResult> {
  const loaded = loadScenario(input);
  if (!loaded.ok) return loaded;
  const limits = readLimits(options);
  if (!limits.ok) return limits;
  if (limits.value.minimumEvents > loaded.value.value.events.length) {
    return scenarioFailure(
      "SYTUI_SCENARIO_MINIMIZATION_BUDGET",
      "invalid-input",
      [`minimum event count at most ${loaded.value.value.events.length}`],
      [`minimum event count ${limits.value.minimumEvents}`],
      "lower minimumEvents so the minimizer can construct a candidate",
      null,
      { operation: "scenario.minimize" },
    );
  }

  let evaluations = 0;
  let passes = 0;
  const original = loaded.value.value;
  const initial = evaluatePredicate(original, predicate, () => {
    evaluations += 1;
  });
  if (!initial.ok) return initial;
  if (!initial.value) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a scenario that satisfies the failure predicate"],
      ["the original scenario did not satisfy the predicate"],
      "make the predicate identify the failure before minimizing",
      null,
      { operation: "scenario.minimize" },
    );
  }

  let current = original;
  let chunkSize = Math.max(1, Math.ceil(current.events.length / 2));
  let budgetExhausted = false;
  let provenMinimal = false;
  let stopReason: ScenarioMinimizationResult["stopReason"] = "predicate-minimized";
  while (current.events.length > limits.value.minimumEvents && passes < limits.value.maxPasses) {
    passes += 1;
    let reduced = false;
    for (let start = 0; start < current.events.length; start += chunkSize) {
      if (evaluations >= limits.value.maxEvaluations) {
        budgetExhausted = true;
        stopReason = "evaluation-budget";
        break;
      }
      const end = Math.min(current.events.length, start + chunkSize);
      const remaining = current.events.slice(0, start).concat(current.events.slice(end));
      if (remaining.length < limits.value.minimumEvents) continue;
      const candidate = makeCandidate(current, remaining);
      const matches = evaluatePredicate(candidate, predicate, () => {
        evaluations += 1;
      });
      if (!matches.ok) return matches;
      if (matches.value) {
        current = candidate;
        reduced = true;
        break;
      }
    }
    if (budgetExhausted) break;
    if (reduced) {
      chunkSize = Math.max(1, Math.min(chunkSize, Math.ceil(current.events.length / 2)));
    } else if (chunkSize === 1) {
      provenMinimal = true;
      stopReason = "predicate-minimized";
      break;
    } else {
      chunkSize = Math.max(1, Math.floor(chunkSize / 2));
    }
  }
  if (!budgetExhausted && current.events.length <= limits.value.minimumEvents) {
    stopReason = "minimum-events";
  } else if (!budgetExhausted && !provenMinimal && passes >= limits.value.maxPasses) {
    budgetExhausted = true;
    stopReason = "pass-budget";
  }

  const minimized = loadScenario(current);
  if (!minimized.ok) return minimized;
  return scenarioSuccess(
    Object.freeze({
      originalScenario: original,
      minimizedScenario: minimized.value.value,
      originalScenarioHash: loaded.value.scenarioHash,
      minimizedScenarioHash: minimized.value.scenarioHash,
      originalEventCount: original.events.length,
      minimizedEventCount: minimized.value.value.events.length,
      evaluations,
      passes,
      budgetExhausted,
      stopReason,
      predicatePreserved: true,
    }),
  );
}

function makeCandidate(
  scenario: Scenario,
  events: readonly Scenario["events"][number][],
): Scenario {
  return Object.freeze({ ...scenario, events: Object.freeze([...events]) });
}

function evaluatePredicate(
  scenario: Scenario,
  predicate: ScenarioFailurePredicate,
  count: () => void,
): ScenarioRunnerResult<boolean> {
  count();
  try {
    const result = predicate(scenario);
    if (typeof result !== "boolean") {
      return scenarioFailure(
        "SYTUI_SCENARIO_INVALID",
        "invalid-input",
        ["a predicate that returns a boolean"],
        ["minimization predicate returned a non-boolean value"],
        "return false or true from the minimization predicate",
        null,
        { operation: "scenario.minimize" },
      );
    }
    return scenarioSuccess(result);
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_SCENARIO_INVALID",
      "invalid-input",
      ["a predicate that returns a boolean"],
      ["minimization predicate threw"],
      "return false or true from the minimization predicate instead of throwing",
      null,
      { operation: "scenario.minimize", cause: redactedCauseMetadata(cause) },
    );
  }
}

function readLimits(options: ScenarioMinimizerOptions): ScenarioRunnerResult<{
  readonly maxEvaluations: number;
  readonly maxPasses: number;
  readonly minimumEvents: number;
}> {
  try {
    const maxEvaluations = options.maxEvaluations ?? DEFAULT_MAX_EVALUATIONS;
    const maxPasses = options.maxPasses ?? DEFAULT_MAX_PASSES;
    const minimumEvents = options.minimumEvents ?? 1;
    if (
      !isBoundedInteger(maxEvaluations, 1, MAX_ALLOWED_EVALUATIONS) ||
      !isBoundedInteger(maxPasses, 1, MAX_ALLOWED_PASSES) ||
      !isBoundedInteger(minimumEvents, 0, Number.MAX_SAFE_INTEGER)
    ) {
      return minimizationLimitFailure();
    }
    return scenarioSuccess(Object.freeze({ maxEvaluations, maxPasses, minimumEvents }));
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_SCENARIO_MINIMIZATION_BUDGET",
      "invalid-input",
      [
        `maxEvaluations 1..${MAX_ALLOWED_EVALUATIONS}`,
        `maxPasses 1..${MAX_ALLOWED_PASSES}`,
        "minimumEvents a non-negative safe integer",
      ],
      ["minimization options could not be read safely"],
      "provide bounded minimization limits",
      null,
      { operation: "scenario.minimize", cause: redactedCauseMetadata(cause) },
    );
  }
}

function minimizationLimitFailure(): ScenarioRunnerResult<never> {
  return scenarioFailure(
    "SYTUI_SCENARIO_MINIMIZATION_BUDGET",
    "invalid-input",
    [
      `maxEvaluations 1..${MAX_ALLOWED_EVALUATIONS}`,
      `maxPasses 1..${MAX_ALLOWED_PASSES}`,
      "minimumEvents a non-negative safe integer",
    ],
    ["invalid minimization bounds"],
    "provide bounded minimization limits",
    null,
    { operation: "scenario.minimize" },
  );
}

function isBoundedInteger(value: number, minimum: number, maximum: number): boolean {
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}
