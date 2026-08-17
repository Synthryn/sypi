import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import type { ScenarioEvent } from "@sytui/spec";
import { describe, expect, it } from "vitest";
import {
  authorizeGoldenUpdate,
  compareReplayHashes,
  createGoldenArtifact,
  EVIDENCE_CLASSES,
  formatStructuralDiff,
  loadScenario,
  replayScenario,
  SeededRandom,
  serializeScenario,
  structuralDiffUnknown,
  type ReplayDispatchContext,
  type ReplayEvidenceObservation,
  type ReplayTarget,
  type ScenarioRunnerError,
  type ScenarioRunnerResult,
  VirtualClock,
} from "../src/index.ts";

const scenarioCase = canonicalValues.cases.find((entry) => entry.id === "scenario");
if (scenarioCase === undefined) throw new Error("canonical scenario fixture is missing");
const loadedFixture = requireSuccess(loadScenario(scenarioCase.value));
const scenarioFixture = loadedFixture.value;

function createEvidenceTarget(
  seenKinds: string[] = [],
  seenContexts: ReplayDispatchContext[] = [],
): ReplayTarget {
  return Object.freeze({
    dispatch(event: ScenarioEvent, context: ReplayDispatchContext) {
      seenKinds.push(event.kind);
      seenContexts.push(context);
      const observations: ReplayEvidenceObservation[] = [
        {
          class: "semantic",
          payload: { class: "semantic", eventKind: event.kind, sequence: event.sequence },
        },
        {
          class: "cell-frame",
          payload: {
            class: "cell-frame",
            columns: context.viewport.columns,
            rows: context.viewport.rows,
            sequence: event.sequence,
          },
        },
        {
          class: "encoder-session",
          payload: {
            class: "encoder-session",
            outputCapacityBytes: context.outputCapacityBytes,
            sequence: event.sequence,
          },
        },
        {
          class: "input-parser-pty",
          payload: { class: "input-parser-pty", route: event.kind, sequence: event.sequence },
        },
        {
          class: "route-multiplexer",
          payload: {
            class: "route-multiplexer",
            routeGeneration: context.routeGeneration,
            sequence: event.sequence,
          },
        },
        {
          class: "pixel-physical",
          payload: { class: "pixel-physical", profile: "virtual-test", sequence: event.sequence },
        },
        {
          class: "accessibility",
          payload: { class: "accessibility", eventKind: event.kind, sequence: event.sequence },
        },
        {
          class: "security",
          payload: { class: "security", eventKind: event.kind, sequence: event.sequence },
        },
        {
          class: "adapter",
          payload: { class: "adapter", eventKind: event.kind, sequence: event.sequence },
        },
      ];
      return {
        ok: true as const,
        value: Object.freeze({ evidence: Object.freeze(observations) }),
      };
    },
  });
}

describe("SyTUI deterministic scenario runner", () => {
  it("loads and canonicalizes the published scenario fixture", () => {
    const loaded = requireSuccess(loadScenario(scenarioCase.value));

    expect(loaded.canonicalJson).toBe(scenarioCase.canonicalJson);
    expect(loaded.scenarioHash).toBe(scenarioCase.sha256);
    expect(loaded.value.events).toHaveLength(3);
  });

  it("accepts canonical JSON text without ambient parsing state", () => {
    const serialized = requireSuccess(serializeScenario(JSON.stringify(scenarioCase.value)));

    expect(serialized.canonicalJson).toBe(scenarioCase.canonicalJson);
    expect(serialized.scenarioHash).toBe(scenarioCase.sha256);
  });

  it("rejects malformed and unknown-critical scenario input with typed errors", () => {
    const malformed = loadScenario('{"spec":');
    const unknown = loadScenario({ ...scenarioFixture, "future-critical": true });

    expect(requireError(malformed).code).toBe("SYTUI_SCENARIO_INVALID");
    expect(requireError(malformed).causeCode).toBe("SYTUI_BOUNDARY_MALFORMED_JSON");
    expect(requireError(unknown).code).toBe("SYTUI_SCENARIO_INVALID");
    expect(requireError(unknown).causeCode).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
    expect(requireError(malformed)).toMatchObject({
      operation: "scenario.load",
      severity: "error",
      retryability: "after-correction",
      terminalOutcome: "rejected",
      contractId: "scenarios",
      contractRevision: "0.2",
      redacted: true,
    });
  });

  it("replays the same scenario into identical evidence and hashes", () => {
    const loaded = loadedFixture;
    const first = requireSuccess(replayScenario(loaded));
    const second = requireSuccess(replayScenario(loaded));

    expect(first.hashes).toEqual(second.hashes);
    expect(first.artifactHash).toBe(second.artifactHash);
    expect(first.evidence).toEqual(second.evidence);
    expect(first.events).toEqual(second.events);
    expect(first.outcome).toBe("closed");
    expect(first.outcomeMatches).toBe(true);
  });

  it("emits all nine evidence classes without opening a terminal", () => {
    const unavailable = requireSuccess(replayScenario(scenarioFixture));

    expect(unavailable.evidence.map((artifact) => artifact.class)).toEqual([...EVIDENCE_CLASSES]);
    expect(unavailable.evidence.every((artifact) => artifact.status === "unavailable")).toBe(true);

    const result = requireSuccess(
      replayScenario(scenarioFixture, { target: createEvidenceTarget() }),
    );
    expect(result.evidence.every((artifact) => artifact.status === "emitted")).toBe(true);
    expect(result.evidence.every((artifact) => artifact.payload !== null)).toBe(true);
    expect(result.hashes.semanticHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.cellFrameHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.transactionHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.traceHash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("dispatches every event kind through the injected target", () => {
    const seenKinds: string[] = [];
    const allEventsScenario = {
      ...scenarioFixture,
      expectedOutcome: "desynchronized" as const,
      events: [
        scenarioFixture.events[0],
        {
          kind: "resize" as const,
          sequence: "2",
          virtualTimeMicros: "1",
          columns: 100,
          rows: 30,
          routeGeneration: "1",
        },
        {
          kind: "output-capacity" as const,
          sequence: "3",
          virtualTimeMicros: "2",
          bytes: 4096,
        },
        {
          kind: "external-result" as const,
          sequence: "4",
          virtualTimeMicros: "3",
          resultId: "probe",
          outcome: "completed" as const,
        },
        {
          kind: "fault" as const,
          sequence: "5",
          virtualTimeMicros: "4",
          faultId: "writer-fault",
          boundary: "writer",
          atOffset: 2,
        },
        {
          kind: "close" as const,
          sequence: "6",
          virtualTimeMicros: "5",
          reason: "failure" as const,
        },
      ],
    };
    const result = requireSuccess(
      replayScenario(allEventsScenario, { target: createEvidenceTarget(seenKinds) }),
    );

    expect(seenKinds).toEqual([
      "input",
      "resize",
      "output-capacity",
      "external-result",
      "fault",
      "close",
    ]);
    expect(result.outcome).toBe("desynchronized");
    expect(result.events).toHaveLength(6);
  });

  it("passes immutable route, capability, and profile identity to the target", () => {
    const contexts: ReplayDispatchContext[] = [];
    const result = requireSuccess(
      replayScenario(scenarioFixture, { target: createEvidenceTarget([], contexts) }),
    );

    expect(result.events).toHaveLength(3);
    expect(contexts[0]?.scenario).toMatchObject({
      scenarioId: "keyboard-pointer-parity",
      contractHash: "a".repeat(64),
      seed: "7",
      unicodeProfileHash: "b".repeat(64),
      themeHash: "c".repeat(64),
      routeEvidence: {
        routeId: "direct-test-route",
        routeGeneration: "1",
      },
      capabilitySnapshot: {
        routeGeneration: "1",
        evidence: [
          {
            feature: "mouse",
            state: "observed",
          },
        ],
      },
    });
    expect(Object.isFrozen(contexts[0]?.scenario)).toBe(true);
    expect(Object.isFrozen(contexts[0]?.scenario.routeEvidence)).toBe(true);
    expect(Object.isFrozen(contexts[0]?.scenario.capabilitySnapshot)).toBe(true);
  });

  it("rejects events after close and forged loaded values", () => {
    const afterClose = replayScenario({
      ...scenarioFixture,
      events: [
        {
          kind: "close" as const,
          sequence: "0",
          virtualTimeMicros: "0",
          reason: "normal" as const,
        },
        scenarioFixture.events[0],
      ],
    });
    const forged = replayScenario({
      value: scenarioFixture,
      canonicalJson: "forged",
      scenarioHash: "0".repeat(64),
    });

    expect(requireError(afterClose).code).toBe("SYTUI_SCENARIO_ORDER_INVALID");
    expect(requireError(forged).code).toBe("SYTUI_SCENARIO_INVALID");
  });

  it("converts replay-target throws into redacted typed failures", () => {
    const target: ReplayTarget = {
      dispatch: () => {
        throw new Error("password=secret-value");
      },
    };
    const result = replayScenario(scenarioFixture, { target });
    const error = requireError(result);

    expect(error).toMatchObject({
      code: "SYTUI_SCENARIO_INVALID",
      operation: "scenario.replay",
      redacted: true,
    });
    expect(error.cause).toMatchObject({ kind: "error", redacted: true });
    expect(error.received).toEqual(["replay target threw during dispatch"]);
  });

  it("rejects malformed replay-target success and failure objects", () => {
    const malformedSuccess = replayScenario(scenarioFixture, {
      target: { dispatch: () => undefined },
    });
    const malformedFailure = replayScenario(scenarioFixture, {
      target: { dispatch: () => ({ ok: false, value: {} }) },
    });

    expect(requireError(malformedSuccess).received).toEqual(["missing typed result discriminant"]);
    expect(requireError(malformedFailure)).toMatchObject({
      code: "SYTUI_SCENARIO_UNAVAILABLE",
      received: ["replay target reported a failure"],
      redacted: true,
    });
  });

  it("records virtual time, route generation, resize, and seeded randomness", () => {
    const resizedScenario = {
      ...scenarioFixture,
      events: [
        scenarioFixture.events[0],
        {
          kind: "resize" as const,
          sequence: "2",
          virtualTimeMicros: "1",
          columns: 100,
          rows: 30,
          routeGeneration: "1",
        },
        {
          kind: "close" as const,
          sequence: "3",
          virtualTimeMicros: "2",
          reason: "normal" as const,
        },
      ],
    };
    const result = requireSuccess(replayScenario(resizedScenario));

    expect(result.finalVirtualTimeMicros).toBe("2");
    expect(result.finalRouteGeneration).toBe("1");
    expect(result.finalViewport).toEqual({ columns: 100, rows: 30 });
    const randomSamples = result.events.map((event) => event.randomSample);
    expect(randomSamples).toHaveLength(3);
    expect(randomSamples.every((sample) => /^[0-9]+$/u.test(sample))).toBe(true);
    expect(new Set(randomSamples).size).toBe(3);
  });

  it("refuses non-monotonic virtual time and event sequence", () => {
    const clock = requireSuccess(VirtualClock.create());
    clock.advanceTo("5");
    const timeError = clock.advanceTo("4");
    const sequenceError = replayScenario({
      ...scenarioFixture,
      events: [scenarioFixture.events[0], { ...scenarioFixture.events[1], sequence: "1" }],
    });

    expect(requireError(timeError).code).toBe("SYTUI_SCENARIO_ORDER_INVALID");
    expect(requireError(sequenceError).code).toBe("SYTUI_SCENARIO_INVALID");
    expect(requireError(sequenceError).causeCode).toBe("SYTUI_CROSS_REFERENCE_INVALID");
  });

  it("returns typed failures for malformed clock and random seeds", () => {
    const invalidClock = VirtualClock.create("not-a-number");
    const clock = requireSuccess(VirtualClock.create());
    const invalidAdvance = clock.advanceTo("not-a-number");
    const invalidRandom = SeededRandom.create("-1");

    expect(requireError(invalidClock).operation).toBe("scenario.clock");
    expect(requireError(invalidAdvance).operation).toBe("scenario.clock");
    expect(requireError(invalidRandom).operation).toBe("scenario.replay");
  });

  it("records explicit unsupported and unavailable evidence outcomes", () => {
    const scenarioWithExternalResult = {
      ...scenarioFixture,
      expectedOutcome: "unavailable" as const,
      events: [
        scenarioFixture.events[0],
        scenarioFixture.events[1],
        {
          kind: "external-result" as const,
          sequence: "3",
          virtualTimeMicros: "2",
          resultId: "probe",
          outcome: "completed" as const,
        },
        {
          kind: "close" as const,
          sequence: "4",
          virtualTimeMicros: "3",
          reason: "normal" as const,
        },
      ],
    };
    const result = requireSuccess(
      replayScenario(scenarioWithExternalResult, {
        unsupportedClasses: ["pixel-physical"],
        unavailableClasses: ["encoder-session"],
        unavailableResultIds: ["probe"],
      }),
    );

    expect(result.outcome).toBe("unavailable");
    expect(result.evidence.find((artifact) => artifact.class === "pixel-physical")).toMatchObject({
      status: "unsupported",
      hash: null,
      payload: null,
    });
    expect(result.evidence.find((artifact) => artifact.class === "encoder-session")).toMatchObject({
      status: "unavailable",
      hash: null,
      payload: null,
    });
  });

  it("compares hashes and formats bounded structural differences", () => {
    const first = requireSuccess(replayScenario(scenarioFixture));
    const second = { ...first.hashes, traceHash: "f".repeat(64) };
    const comparison = compareReplayHashes(first.hashes, second);
    const diff = requireSuccess(
      structuralDiffUnknown({ a: 1, secret: "one" }, { a: 2, secret: "two" }),
    );

    expect(comparison.equal).toBe(false);
    expect(comparison.differences[0]?.path).toBe(".traceHash");
    expect(formatStructuralDiff(diff)).toContain("changed $.a");
    expect(formatStructuralDiff(diff)).toContain("<string:length=3>");

    const nullDiff = requireSuccess(structuralDiffUnknown({ value: null }, {}));
    expect(nullDiff.differences[0]).toMatchObject({
      expectedPresent: true,
      receivedPresent: false,
      expected: "null",
    });
    expect(formatStructuralDiff(nullDiff)).toContain("received <missing>");
  });

  it("requires reason, contract revision, and profile for golden updates", () => {
    expect(requireError(authorizeGoldenUpdate({})).code).toBe(
      "SYTUI_GOLDEN_AUTHORIZATION_REQUIRED",
    );
    expect(
      requireError(
        authorizeGoldenUpdate({
          reason: "refresh",
          contractRevision: "scenarios:0.1",
          profileVersion: "p1",
          reviewedDiff: true,
        }),
      ).received,
    ).toEqual(["scenarios:0.1"]);

    const artifact = requireSuccess(
      createGoldenArtifact(scenarioFixture, {
        reason: "refresh deterministic fixture",
        contractRevision: "scenarios:0.2",
        profileVersion: "unicode-17-narrow-v1",
        reviewedDiff: true,
      }),
    );
    expect(artifact.canonicalJson).toContain("refresh deterministic fixture");
    expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/u);

    const forged = createGoldenArtifact(
      { value: scenarioFixture, canonicalJson: "forged", scenarioHash: "0".repeat(64) },
      {
        reason: "refresh deterministic fixture",
        contractRevision: "scenarios:0.2",
        profileVersion: "unicode-17-narrow-v1",
        reviewedDiff: true,
      },
    );
    expect(requireError(forged).code).toBe("SYTUI_SCENARIO_INVALID");
  });
});

function requireError<Value>(result: ScenarioRunnerResult<Value>): ScenarioRunnerError {
  if (result.ok) throw new Error("expected a scenario runner failure");
  return result.error;
}

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected scenario runner failure: ${result.error.code}`);
  return result.value;
}
