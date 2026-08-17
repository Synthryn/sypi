import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { createMemoryHost, createRetainedHost } from "@sytui/core";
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
  serializeReplayArtifact,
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

  it("preserves only bounded allowlisted primitives in redacted output", () => {
    const redacted = requireJsonObject(
      redactJsonValue({
        cards: 42,
        columns: 1_000_001,
        conflict: false,
        flags: true,
        outputCapacityBytes: 16 * 1024 * 1024 + 1,
        routeGeneration: "18446744073709551616",
        rows: 24,
        sequence: "18446744073709551616",
      }),
    );
    const text = JSON.stringify(redacted);

    expect(redacted.columns).toBe("<redacted>");
    expect(redacted.outputCapacityBytes).toBe("<redacted>");
    expect(redacted.conflict).toBe(false);
    expect(redacted.rows).toBe(24);
    expect(redacted.sequence).toBe("<text:length=20>");
    expect(redacted.routeGeneration).toBe("<text:length=20>");
    expect(text).toContain("<redacted>");
    expect(text).not.toContain("18446744073709551616");
    expect(text).not.toContain("42");
    expect(text).not.toContain("true");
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

  it("contains hostile spans, pump limits, and replay artifacts in typed failures", () => {
    const profiler = requireSuccess(createPhaseProfiler({ nowMicros: () => "0" }));
    const hostileSpan = new Proxy(
      {},
      {
        get: () => {
          throw new Error("password=hunter2");
        },
      },
    );
    const inspector = createTraceInspector(createValidViewer());
    const artifact = serializeReplayArtifact(
      new Proxy(
        {},
        {
          get: () => {
            throw new Error("password=hunter2");
          },
        },
      ),
    );

    expect(requireError(profiler.end(hostileSpan))).toMatchObject({
      code: "SYTUI_DIAGNOSTIC_INVALID",
      operation: "diagnostics.doctor",
      redacted: true,
    });
    expect(requireError(inspector.pump(Symbol("hostile-limit")))).toMatchObject({
      code: "SYTUI_INSPECTOR_MALFORMED",
      operation: "diagnostics.inspect",
    });
    expect(requireError(artifact)).toMatchObject({ code: "SYTUI_SCENARIO_INVALID" });
    expect(JSON.stringify(requireError(artifact))).not.toContain("hunter2");
  });

  it("reports pass-budget exhaustion when a further minimization pass could reduce", () => {
    const result = requireSuccess(
      minimizeScenario(scenario, () => true, { maxPasses: 1, minimumEvents: 0 }),
    );

    expect(result).toMatchObject({ budgetExhausted: true, stopReason: "pass-budget" });
    expect(result.minimizedEventCount).toBeGreaterThan(0);
  });

  it("preserves a proven-minimal result and safely reads hostile minimizer options", () => {
    const minimal = requireSuccess(
      minimizeScenario(
        scenario,
        (candidate) => candidate.events.length === scenario.events.length,
        {
          maxPasses: 2,
        },
      ),
    );
    const hostileOptions = new Proxy(
      {},
      {
        get: () => {
          throw new Error("password=hunter2");
        },
      },
    );
    const hostile = minimizeScenario(scenario, () => true, hostileOptions);

    expect(minimal).toMatchObject({ budgetExhausted: false, stopReason: "predicate-minimized" });
    expect(requireError(hostile)).toMatchObject({
      code: "SYTUI_SCENARIO_MINIMIZATION_BUDGET",
      operation: "scenario.minimize",
      redacted: true,
    });
    expect(JSON.stringify(requireError(hostile))).not.toContain("hunter2");
  });

  it("uses the normalized unavailable result IDs without rereading option accessors", () => {
    const replayable = createExternalResultScenario();
    let unavailableReads = 0;
    const unavailableValues: Record<string, unknown> = {};
    Object.defineProperty(unavailableValues, "0", { value: Object.freeze(["probe"]) });
    Object.defineProperty(unavailableValues, "1", {
      get: () => {
        throw new Error("password=hunter2");
      },
    });
    const options: ReplayOptions = {};
    Object.defineProperty(options, "unavailableResultIds", {
      get: () => Reflect.get(unavailableValues, String(unavailableReads++)),
    });
    const replayed = requireSuccess(replayScenario(replayable, options));

    expect(unavailableReads).toBe(1);
    expect(replayed.events.find((event) => event.kind === "external-result")).toMatchObject({
      status: "unavailable",
    });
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

  it("distinguishes missing replay payload fields from null without exposing forged text", () => {
    const baseline = requireSuccess(replayScenario(scenario));
    const expected = changeSemanticPayload(baseline, Object.freeze({ marker: null }));
    const received = changeSemanticPayload(baseline, Object.freeze({}));
    const missingDiff = formatReplayDiff(expected, received);
    const forgedDiff = formatReplayDiff(
      baseline,
      Object.freeze({ ...baseline, scenarioHash: "\u001b[2Jpassword=hunter2" }),
    );

    expect(missingDiff).toContain("null");
    expect(missingDiff).toContain("<missing>");
    expect(forgedDiff).toContain("<text:length=");
    expect(forgedDiff).not.toContain("\u001b");
    expect(forgedDiff).not.toContain("hunter2");
  });

  it("rejects empty selected snapshots and unordered uint64 trace rows", () => {
    const empty = createTraceInspector(
      createForgedViewer({ selectedIndex: 0, rows: [], recordCount: 0, gapCount: 0 }),
    );
    const unordered = createTraceInspector(
      createForgedViewer({
        selectedIndex: null,
        rows: [
          { kind: "record", sequence: "1", label: "frame", detail: "ready" },
          { kind: "gap", sequence: "0", label: "gap dropped", detail: "0 records 0-0" },
        ],
        recordCount: 1,
        gapCount: 1,
      }),
    );
    requireSuccess(empty.submit({ requestId: "empty", op: "snapshot" }));
    requireSuccess(unordered.submit({ requestId: "unordered", op: "snapshot" }));

    expect(requireSuccess(empty.pump())[0]).toMatchObject({
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE" },
    });
    expect(requireSuccess(unordered.pump())[0]).toMatchObject({
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE" },
    });
  });

  it("isolates async transport rejection, stalled backpressure, and disconnect terminals", async () => {
    const viewer = createValidViewer();
    const rejected = createTraceInspector(viewer, {
      maxPendingRequests: 2,
      send: () => Promise.reject(new Error("password=hunter2")),
    });
    requireSuccess(rejected.submit({ requestId: "one", op: "snapshot" }));
    requireSuccess(rejected.submit({ requestId: "two", op: "snapshot" }));
    expect(requireSuccess(rejected.pump())).toHaveLength(1);
    await Promise.resolve();
    await Promise.resolve();
    const terminated = requireSuccess(rejected.pump());

    expect(rejected.state()).toMatchObject({
      disconnected: true,
      pendingRequests: 0,
      terminatedRequests: 2,
      transportFailures: 1,
    });
    expect(terminated[0]).toMatchObject({
      requestId: "two",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE", contractId: "traces" },
    });
    expect(terminated[1]).toMatchObject({
      requestId: "one",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE", contractId: "traces" },
    });

    const stalled = createTraceInspector(viewer, {
      maxPendingRequests: 2,
      send: () => new Promise<void>(() => undefined),
    });
    requireSuccess(stalled.submit({ requestId: "one", op: "snapshot" }));
    requireSuccess(stalled.submit({ requestId: "two", op: "snapshot" }));
    requireSuccess(stalled.pump());
    expect(stalled.state()).toMatchObject({ inFlightSends: 1, pendingRequests: 1 });
    expect(requireSuccess(stalled.pump())).toHaveLength(0);
    stalled.disconnect();
    const disconnected = requireSuccess(stalled.pump());
    expect(disconnected[0]).toMatchObject({
      requestId: "two",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE" },
    });
    expect(disconnected[1]).toMatchObject({
      requestId: "one",
      ok: false,
      error: { code: "SYTUI_INSPECTOR_FAILURE" },
    });
    const unavailable = requireError(stalled.submit({ requestId: "three", op: "snapshot" }));
    expect(unavailable).toMatchObject({ class: "unavailable", terminalOutcome: "unavailable" });
    expect(unavailable.remedy).toContain("reconnect");

    const lateSettlement = createDeferred<void>();
    const late = createTraceInspector(viewer, { send: () => lateSettlement.promise });
    requireSuccess(late.submit({ requestId: "late", op: "snapshot" }));
    requireSuccess(late.pump());
    late.disconnect();
    expect(requireSuccess(late.pump())).toMatchObject([
      { requestId: "late", ok: false, error: { code: "SYTUI_INSPECTOR_FAILURE" } },
    ]);
    lateSettlement.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(requireSuccess(late.pump())).toHaveLength(0);
    expect(late.state()).toMatchObject({ inFlightSends: 0, terminatedRequests: 1 });
  });

  it("contains malformed viewers and inspector failures without touching public host state", () => {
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

    requireCoreSuccess(host.session.reduceNext());
    expect(fingerprintHost(host)).not.toBe(before);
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

function createExternalResultScenario() {
  const closing = scenario.events.at(-1);
  if (closing?.kind !== "close") throw new Error("scenario fixture has no closing event");
  return {
    ...scenario,
    events: Object.freeze([
      ...scenario.events.slice(0, -1),
      {
        kind: "external-result" as const,
        outcome: "completed" as const,
        resultId: "probe",
        sequence: "3",
        virtualTimeMicros: "2",
      },
      Object.freeze({ ...closing, sequence: "4", virtualTimeMicros: "3" }),
    ]),
  };
}

function changeSemanticPayload(baseline: ReplayResult, payload: JsonObject): ReplayResult {
  return Object.freeze({
    ...baseline,
    evidence: Object.freeze(
      baseline.evidence.map((artifact) =>
        artifact.class === "semantic" ? Object.freeze({ ...artifact, payload }) : artifact,
      ),
    ),
  });
}

function createForgedViewer(snapshot: {
  readonly selectedIndex: number | null;
  readonly rows: readonly {
    readonly kind: "record" | "gap";
    readonly sequence: string;
    readonly label: string;
    readonly detail: string;
  }[];
  readonly recordCount: number;
  readonly gapCount: number;
}): ReadOnlyTraceViewer {
  const frozen = Object.freeze({
    selectedIndex: snapshot.selectedIndex,
    rows: Object.freeze(snapshot.rows.map((row) => Object.freeze({ ...row }))),
    recordCount: snapshot.recordCount,
    gapCount: snapshot.gapCount,
  });
  return Object.freeze({
    render: () => "forged trace viewer",
    select: () => Object.freeze({ ok: true as const, value: frozen }),
    snapshot: () => frozen,
  });
}

function requireJsonObject(value: JsonValue): JsonObject {
  if (!isJsonObject(value)) throw new Error("expected a JSON object");
  return value;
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

function createDeferred<Value>(): {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
} {
  let resolver: ((value: Value) => void) | null = null;
  const promise = new Promise<Value>((resolve) => {
    resolver = resolve;
  });
  if (resolver === null) throw new Error("deferred resolver is missing");
  return { promise, resolve: resolver };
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
  readonly memory: ReturnType<typeof createMemoryHost>;
  readonly session: ReturnType<typeof createRetainedHost>;
} {
  const memory = createMemoryHost(1n);
  const session = createRetainedHost(1n, { viewport: { columns: 80, rows: 24 } });
  requireCoreSuccess(memory.open());
  requireCoreSuccess(session.open());
  requireCoreSuccess(
    session.enqueue({ inputRoute: "keyboard", kind: "command", commandId: "dialog.open" }),
  );
  return { memory, session };
}

function fingerprintHost(host: {
  readonly memory: ReturnType<typeof createMemoryHost>;
  readonly session: ReturnType<typeof createRetainedHost>;
}): string {
  return JSON.stringify({
    input: {
      lastCommand: host.session.state.lastCommand,
      lastPointer: host.session.state.lastPointer,
    },
    render: host.memory.state.terminal,
    restore: {
      memory: host.memory.state.recoveryState,
      session: host.session.state.recoveryState,
    },
    scheduler: host.session.state.scheduler,
    writer: host.memory.state.writer,
  });
}

function requireCoreSuccess<Value>(
  result: Readonly<{ readonly ok: true; readonly value: Value }> | Readonly<{ readonly ok: false }>,
): Value {
  if (!result.ok) throw new Error("public memory host fixture failed");
  return result.value;
}

function requireError<Value>(result: ScenarioRunnerResult<Value>): ScenarioRunnerError {
  if (result.ok) throw new Error("expected a scenario runner failure");
  return result.error;
}

function requireSuccess<Value>(result: ScenarioRunnerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}
