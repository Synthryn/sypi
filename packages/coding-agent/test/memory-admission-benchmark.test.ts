/**
 * Deterministic benchmark evidence for the public optional-context contract.
 * It deliberately evaluates an answer predicate rather than a provider so it
 * is hermetic; provider-backed corpus runs remain an explicit owner action.
 */
import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it } from "vitest";
import type { ContextAppendCandidate } from "../src/extension-api.ts";
import { ContextAppendBudget, ContextAppendCoordinator } from "../src/core/context-append.ts";

interface BenchmarkScenario {
  readonly id: string;
  readonly requiredFact: string;
}

interface BenchmarkMeasurement {
  readonly admittedTokens: number;
  readonly successfulTasks: number;
  readonly taskCount: number;
}

const SCENARIOS: readonly BenchmarkScenario[] = [
  { id: "project-convention", requiredFact: "use the project state directory" },
  { id: "user-preference", requiredFact: "keep responses terse" },
];

function recallCandidate(scenario: BenchmarkScenario): ContextAppendCandidate {
  const content: AgentMessage = {
    role: "user",
    content: scenario.requiredFact,
    timestamp: 1,
  };
  return {
    id: `memory:benchmark:${scenario.id}`,
    source: "sypi-memory",
    kind: "memory",
    content,
    required: false,
    value: 10,
    worstCaseTokens: 32,
  };
}

function distractorCandidate(scenario: BenchmarkScenario): ContextAppendCandidate {
  return {
    id: `memory:benchmark:${scenario.id}:distractor`,
    source: "sypi-memory",
    kind: "memory",
    content: { role: "user", content: "unrelated historical note", timestamp: 1 },
    required: false,
    value: 1,
    worstCaseTokens: 64,
  };
}

async function measure(useRecall: boolean): Promise<BenchmarkMeasurement> {
  let admittedTokens = 0;
  let successfulTasks = 0;
  for (const scenario of SCENARIOS) {
    const coordinator = new ContextAppendCoordinator(
      new ContextAppendBudget({ limitTokens: 32, reserveOutputTokens: 0 }),
    );
    const candidates = useRecall ? [recallCandidate(scenario), distractorCandidate(scenario)] : [];
    const offered = await coordinator.offerAll(candidates);
    const admitted: ContextAppendCandidate[] = [];
    for (const result of offered) {
      if (!result.reserved) continue;
      await coordinator.commit(result.reservation);
      admitted.push(result.reservation.candidate);
      admittedTokens += result.reservation.candidate.worstCaseTokens;
    }
    if (
      admitted.some(
        (candidate) =>
          candidate.content.role === "user" && candidate.content.content === scenario.requiredFact,
      )
    ) {
      successfulTasks += 1;
    }
  }
  return { admittedTokens, successfulTasks, taskCount: SCENARIOS.length };
}

describe("memory admission benchmark", () => {
  it("measures bounded recall against token use and task-success fixtures", async () => {
    const withoutRecall = await measure(false);
    const withRankedRecall = await measure(true);

    expect(withoutRecall).toEqual({ admittedTokens: 0, successfulTasks: 0, taskCount: 2 });
    expect(withRankedRecall).toEqual({ admittedTokens: 64, successfulTasks: 2, taskCount: 2 });
  });
});
