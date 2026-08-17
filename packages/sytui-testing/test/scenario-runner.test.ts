import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import {
  authorizeGoldenUpdate,
  compareReplayHashes,
  createGoldenArtifact,
  EVIDENCE_CLASSES,
  formatStructuralDiff,
  loadScenario,
  replayScenario,
  serializeScenario,
  structuralDiffUnknown,
  type ScenarioRunnerError,
  type ScenarioRunnerResult,
  VirtualClock,
} from "../src/index.ts";

const scenarioCase = canonicalValues.cases.find((entry) => entry.id === "scenario");
if (scenarioCase === undefined) throw new Error("canonical scenario fixture is missing");
const loadedFixture = requireSuccess(loadScenario(scenarioCase.value));
const scenarioFixture = loadedFixture.value;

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
    const result = requireSuccess(replayScenario(scenarioFixture));

    expect(result.evidence.map((artifact) => artifact.class)).toEqual([...EVIDENCE_CLASSES]);
    expect(result.evidence.every((artifact) => artifact.status === "emitted")).toBe(true);
    expect(result.hashes.semanticHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.cellFrameHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.transactionHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.hashes.traceHash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("records virtual time, route generation, resize, and seeded randomness", () => {
    const result = requireSuccess(replayScenario(scenarioFixture));

    expect(result.finalVirtualTimeMicros).toBe("2");
    expect(result.finalRouteGeneration).toBe("1");
    expect(result.finalViewport).toEqual({ columns: 80, rows: 24 });
    const randomSamples = result.events.map((event) => event.randomSample);
    expect(randomSamples).toHaveLength(3);
    expect(randomSamples.every((sample) => /^[0-9]+$/u.test(sample))).toBe(true);
    expect(new Set(randomSamples).size).toBe(3);
  });

  it("refuses non-monotonic virtual time and event sequence", () => {
    const clock = new VirtualClock();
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
        }),
      ).received,
    ).toEqual(["scenarios:0.1"]);

    const artifact = requireSuccess(
      createGoldenArtifact(scenarioFixture, {
        reason: "refresh deterministic fixture",
        contractRevision: "scenarios:0.2",
        profileVersion: "unicode-17-narrow-v1",
      }),
    );
    expect(artifact.canonicalJson).toContain("refresh deterministic fixture");
    expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/u);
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
