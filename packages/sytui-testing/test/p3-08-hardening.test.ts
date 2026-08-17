import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import type { JsonObject, JsonValue } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import {
  createPhaseProfiler,
  createTraceInspector,
  createTraceViewer,
  formatReplayDiff,
  loadScenario,
  minimizeScenario,
  redactJsonValue,
  replayScenario,
  type EvidenceArtifact,
  type ReadOnlyTraceViewer,
  type ReplayOptions,
  type ReplayResult,
  type ScenarioRunnerError,
  type ScenarioRunnerResult,
} from "../src/index.ts";

const scenarioCase = canonicalValues.cases.find((entry) => entry.id === "scenario");
if (scenarioCase === undefined) throw new Error("canonical scenario fixture is missing");
const scenario = requireSuccess(loadScenario(scenarioCase.value)).value;

describe("P3-08 hostile diagnostic boundaries", () => {
  it("redacts unknown text and keys, rejects malformed privacy modes, and resists pollution", () => {
    const polluted: Record<string, JsonValue> = {};
    Object.setPrototypeOf(polluted, null);
    Object.defineProperty(polluted, "__proto__", {
      configurable: true,
      enumerable: true,
      value: "private customer transcript",
      writable: true,
    });
    Object.defineProperty(polluted, "\u001b[2Jsecret", {
      configurable: true,
      enumerable: true,
      value: "password=hunter2",
      writable: true,
    });
    Object.defineProperty(polluted, "class", {
      configurable: true,
      enumerable: true,
      value: "private-customer",
      writable: true,
    });
    const redacted = redactJsonValue(polluted);
    const text = JSON.stringify(redacted);
    const malformedMode = replayScenario(scenario, createMalformedPrivacyOptions());

    expect(Object.getPrototypeOf(redacted)).toBeNull();
    expect(text).not.toContain("private customer transcript");
    expect(text).not.toContain("private-customer");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("\u001b");
    expect(requireError(malformedMode)).toMatchObject({
      code: "SYTUI_SCENARIO_INVALID",
      operation: "scenario.replay",
      redacted: true,
    });
  });

  it("rejects proxies without leaking trap data at privacy and replay boundaries", () => {
    const privateProxy = new Proxy(
      { transcript: "private customer transcript" },
      {
        ownKeys: () => {
          throw new Error("password=hunter2");
        },
      },
    );
    const target = new Proxy(
      { dispatch: () => ({ ok: true, value: {} }) },
      {
        get: () => {
          throw new Error("Authorization: Bearer secret-token");
        },
      },
    );
    const result = replayScenario(scenario, { target });

    expect(redactJsonValue(privateProxy)).toBe("<invalid-value>");
    expect(JSON.stringify(requireError(result))).not.toContain("secret-token");
  });

  it("reconstructs forged target failures and freezes canonical nested evidence", () => {
    const forged = replayScenario(scenario, {
      target: {
        dispatch: () => ({
          ok: false,
          error: {
            redacted: true,
            received: ["password=hunter2\u001b[31m"],
          },
        }),
      },
    });
    const sourcePayload = {
      nested: { message: "private customer transcript" },
      password: "hunter2",
    };
    const replayed = requireSuccess(
      replayScenario(scenario, {
        target: {
          dispatch: () => ({
            ok: true,
            value: { evidence: [{ class: "semantic", payload: sourcePayload }] },
          }),
        },
      }),
    );
    const semantic = requireSemanticEvidence(replayed);
    const payload = requireSemanticPayload(semantic);
    const initialHash = semantic.hash;

    expect(JSON.stringify(requireError(forged))).not.toContain("hunter2");
    expect(requireError(forged)).toMatchObject({ code: "SYTUI_SCENARIO_UNAVAILABLE" });
    expect(Object.isFrozen(payload)).toBe(true);
    expectFrozenObservationArray(payload);
    expect(() => appendFrozenObservation(payload)).toThrow(TypeError);
    expect(semantic.hash).toBe(initialHash);
    expect(JSON.stringify(semantic.payload)).not.toContain("private customer transcript");
  });

  it("requires a valid injected uint64 clock and reports every clock boundary", () => {
    const absent = createPhaseProfiler();
    const throwing = requireSuccess(
      createPhaseProfiler({
        nowMicros: () => {
          throw new Error("password=hunter2");
        },
      }),
    );
    const maximum = requireSuccess(
      createPhaseProfiler({ nowMicros: () => "18446744073709551615" }),
    );
    const maximumSpan = requireSuccess(maximum.start("layout"));
    const tooLarge = requireSuccess(
      createPhaseProfiler({ nowMicros: () => "18446744073709551616" }),
    );
    const backwardsClock = createSequenceClock(["2", "1"]);
    const backwards = requireSuccess(createPhaseProfiler({ nowMicros: backwardsClock }));
    const backwardsSpan = requireSuccess(backwards.start("layout"));

    expect(requireError(absent)).toMatchObject({ contractId: "traces", contractRevision: "0.2" });
    expect(requireError(throwing.start("layout"))).toMatchObject({ class: "unavailable" });
    expect(requireSuccess(maximum.end(maximumSpan)).durationMicros).toBe("0");
    expect(requireError(tooLarge.start("layout")).code).toBe("SYTUI_DIAGNOSTIC_INVALID");
    expect(requireError(backwards.end(backwardsSpan)).code).toBe("SYTUI_DIAGNOSTIC_INVALID");
  });

  it("reports pass-budget exhaustion when a further minimization pass could reduce", () => {
    const result = requireSuccess(
      minimizeScenario(scenario, () => true, { maxPasses: 1, minimumEvents: 0 }),
    );

    expect(result).toMatchObject({ budgetExhausted: true, stopReason: "pass-budget" });
    expect(result.minimizedEventCount).toBeGreaterThan(0);
  });

  it("diffs all replay fields and bounded semantic payload details", () => {
    const baseline = requireSuccess(
      replayScenario(scenario, {
        target: {
          dispatch: () => ({
            ok: true,
            value: { evidence: [{ class: "semantic", payload: { field: 1 } }] },
          }),
        },
      }),
    );
    const semantic: EvidenceArtifact = Object.freeze({
      class: "semantic",
      status: "emitted",
      hash: "f".repeat(64),
      payload: Object.freeze({
        authority: "semantic snapshot",
        class: "semantic",
        observations: Object.freeze([Object.freeze({ field: 2 })]),
      }),
    });
    const received = changeReplayResult(baseline, semantic);
    const diff = formatReplayDiff(baseline, received);

    expect(diff).toContain("events[0].randomSample");
    expect(diff).toContain("finalVirtualTimeMicros");
    expect(diff).toContain("finalRouteGeneration");
    expect(diff).toContain("finalViewport.columns");
    expect(diff).toContain("closeReason");
    expect(diff).toContain("evidence[0].payload");
  });

  it("isolates async transport rejection, stalled backpressure, and disconnect terminals", async () => {
    const viewer = createValidViewer();
    const rejected = createTraceInspector(viewer, {
      maxPendingRequests: 2,
      send: () => Promise.reject(new Error("password=hunter2")),
    });
    requireSuccess(rejected.submit({ requestId: "one", op: "snapshot" }));
    requireSuccess(rejected.submit({ requestId: "two", op: "snapshot" }));
    expect(rejected.pump()).toHaveLength(1);
    await Promise.resolve();
    await Promise.resolve();
    const terminated = rejected.pump();

    expect(rejected.state()).toMatchObject({
      disconnected: true,
      pendingRequests: 0,
      terminatedRequests: 1,
      transportFailures: 1,
    });
    expect(terminated[0]).toMatchObject({
      requestId: "two",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE", contractId: "traces" },
    });

    const stalled = createTraceInspector(viewer, {
      maxPendingRequests: 2,
      send: () => new Promise<void>(() => undefined),
    });
    requireSuccess(stalled.submit({ requestId: "one", op: "snapshot" }));
    requireSuccess(stalled.submit({ requestId: "two", op: "snapshot" }));
    stalled.pump();
    expect(stalled.state()).toMatchObject({ inFlightSends: 1, pendingRequests: 1 });
    expect(stalled.pump()).toHaveLength(0);
    stalled.disconnect();
    expect(stalled.pump()[0]).toMatchObject({
      requestId: "two",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE" },
    });
  });

  it("contains malformed viewers and inspector failures without touching host-state fingerprints", () => {
    const hostileEntries = new Proxy([], {
      get: () => {
        throw new Error("password=hunter2");
      },
    });
    const host = createHostFixture();
    const before = fingerprintHost(host);
    const inspector = createTraceInspector(createValidViewer());
    const malformedRequest = new Proxy(
      {},
      {
        get: () => {
          throw new Error("password=hunter2");
        },
      },
    );

    expect(requireError(createTraceViewer(hostileEntries))).toMatchObject({ contractId: "traces" });
    expect(requireError(inspector.submit(malformedRequest))).toMatchObject({
      code: "SYTUI_INSPECTOR_MALFORMED",
      contractId: "traces",
    });
    inspector.disconnect();
    expect(fingerprintHost(host)).toBe(before);

    host.input.push("keyboard:confirm");
    host.scheduler += 1;
    host.render.push("frame:2");
    host.restored = true;
    expect(fingerprintHost(host)).toContain("keyboard:confirm");
    expect(fingerprintHost(host)).toContain("frame:2");
    expect(host.restored).toBe(true);
  });
});

function createValidViewer(): ReadOnlyTraceViewer {
  const snapshot = Object.freeze({
    selectedIndex: null,
    rows: Object.freeze([
      Object.freeze({ kind: "record" as const, sequence: "0", label: "frame", detail: "ready" }),
    ]),
    recordCount: 1,
    gapCount: 0,
  });
  return Object.freeze({
    render: () => "trace viewer",
    select: () => Object.freeze({ ok: true as const, value: snapshot }),
    snapshot: () => snapshot,
  });
}

function createMalformedPrivacyOptions(): ReplayOptions {
  return new Proxy<ReplayOptions>(
    {},
    {
      get: (_target, property) => (property === "privacyMode" ? "typo" : undefined),
    },
  );
}

function requireSemanticEvidence(result: ReplayResult): EvidenceArtifact {
  const evidence = result.evidence.find((artifact) => artifact.class === "semantic");
  if (evidence === undefined) throw new Error("semantic evidence is missing");
  return evidence;
}

function requireSemanticPayload(evidence: EvidenceArtifact): JsonObject {
  const payload = evidence.payload;
  if (!isJsonObject(payload)) {
    throw new Error("semantic evidence payload is missing");
  }
  return payload;
}

function isJsonObject(value: JsonValue | null): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function expectFrozenObservationArray(payload: JsonObject): void {
  const observations = payload.observations;
  if (!Array.isArray(observations)) throw new Error("semantic observations are missing");
  if (!Object.isFrozen(observations)) throw new Error("semantic observations are mutable");
}

function appendFrozenObservation(payload: JsonObject): void {
  const observations = payload.observations;
  if (!Array.isArray(observations)) throw new Error("semantic observations are missing");
  Reflect.apply(Array.prototype.push, observations, ["mutation"]);
}

function createSequenceClock(values: readonly string[]): () => string {
  let index = 0;
  return (): string => {
    const value = values[index];
    index += 1;
    return value ?? "0";
  };
}

function changeReplayResult(baseline: ReplayResult, semantic: EvidenceArtifact): ReplayResult {
  return Object.freeze({
    ...baseline,
    evidence: Object.freeze(
      baseline.evidence.map((artifact) => replaceSemanticEvidence(artifact, semantic)),
    ),
    events: Object.freeze(baseline.events.map(changeFirstReplayEvent)),
    finalVirtualTimeMicros: "99",
    finalRouteGeneration: "9",
    finalViewport: Object.freeze({ columns: 20, rows: 5 }),
    closeReason: "failure",
  });
}

function replaceSemanticEvidence(
  artifact: EvidenceArtifact,
  replacement: EvidenceArtifact,
): EvidenceArtifact {
  return artifact.class === "semantic" ? replacement : artifact;
}

function changeFirstReplayEvent(
  event: ReplayResult["events"][number],
  index: number,
): ReplayResult["events"][number] {
  return index === 0 ? Object.freeze({ ...event, randomSample: "999" }) : event;
}

function createHostFixture(): {
  readonly input: string[];
  readonly render: string[];
  scheduler: number;
  restored: boolean;
} {
  return { input: ["keyboard:open"], render: ["frame:1"], scheduler: 1, restored: false };
}

function fingerprintHost(host: {
  readonly input: readonly string[];
  readonly render: readonly string[];
  readonly scheduler: number;
  readonly restored: boolean;
}): string {
  return JSON.stringify({
    input: host.input,
    render: host.render,
    scheduler: host.scheduler,
    restored: host.restored,
  });
}

function requireError<Value>(result: ScenarioRunnerResult<Value>): ScenarioRunnerError {
  if (result.ok) throw new Error("expected a scenario runner failure");
  return result.error;
}

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
