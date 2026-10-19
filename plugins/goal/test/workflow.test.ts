import { expect, it } from "vitest";
import {
  captureGoalEnvelope,
  captureGoalPayload,
  decodeGoalEnvelope,
  decodeGoalPayload,
  IncompatibleGoalDataError,
  type EnvelopeV1,
  type Phase,
} from "../src/protocol.ts";
import { reduceGoal, type GoalObservation } from "../host/workflow-model.ts";

const bytes = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
function envelope(phase: Phase = "running"): EnvelopeV1 {
  return {
    formatVersion: 1,
    workflowId: "workflow",
    revision: "revision",
    namespace: "private",
    package: {
      origin: "local",
      id: "goal",
      digest: "digest",
      version: { major: 1, minor: 0, patch: 0 },
    },
    original: {
      scope: {
        runtimeId: "runtime",
        historyId: "history",
        sessionId: "session",
        profileId: "profile",
        runId: "run",
        operationId: "operation",
        generation: "generation",
        configRevision: "configuration",
      },
      snapshotRef: "original-snapshot",
      historyCutRef: "original-cut",
    },
    currentWorkId: "work",
    lastResume: null,
    retainedReferences: ["original-cut", "original-snapshot"],
    payload: {
      schemaVersion: 1,
      goalText: "  Preserve this goal 🌱  ",
      progressNote: "",
      phase,
      checkpointId: "checkpoint",
      receiptCursorRef: "cursor",
    },
  };
}
function observation(
  kind: "progress" | "stop" | "quiescent" | "completion" | "uncertain",
): GoalObservation {
  return {
    kind,
    workflowId: "workflow",
    sourceRevision: "revision",
    workId: "work",
    progressNote: "Observed useful result",
  };
}

it("goal payload validates bounded Unicode and rejects malformed input", () => {
  const payload = envelope().payload;
  const boundary = { ...payload, goalText: "🌱".repeat(2048), progressNote: "é".repeat(1024) };
  expect(decodeGoalPayload(bytes(boundary))).toEqual(boundary);
  const malformedPhase = { ...payload, phase: ["running"] };
  expect(() => captureGoalPayload(malformedPhase)).toThrow("invalid goal data");
  expect(() => decodeGoalPayload(bytes(malformedPhase))).toThrow("invalid goal data");
  const malformedEnvelope = { ...envelope(), payload: malformedPhase };
  expect(() => captureGoalEnvelope(malformedEnvelope)).toThrow("invalid goal data");
  expect(() => decodeGoalEnvelope(bytes(malformedEnvelope))).toThrow("invalid goal data");
  expect(() => captureGoalPayload({ ...boundary, goalText: `${boundary.goalText}a` })).toThrow(
    new TypeError("invalid goal data"),
  );
  expect(() =>
    captureGoalPayload({ ...boundary, progressNote: `${boundary.progressNote}a` }),
  ).toThrow(new TypeError("invalid goal data"));
  for (const goalText of ["\ud800", "\udc00", "\ud800a", "\0", " \t "])
    expect(() => captureGoalPayload({ ...payload, goalText })).toThrow(
      new TypeError("invalid goal data"),
    );
  expect(() => captureGoalPayload({ ...payload, extra: true })).toThrow(
    new TypeError("invalid goal data"),
  );
  expect(() => captureGoalPayload({ ...payload, goalText: "a" + "\u0001".repeat(8191) })).toThrow(
    new TypeError("invalid goal data"),
  );
  expect(() => captureGoalPayload({ ...payload, checkpointId: "x".repeat(257) })).toThrow(
    new TypeError("invalid goal data"),
  );
  expect(() => captureGoalPayload({ ...payload, schemaVersion: 2 })).toThrow(
    IncompatibleGoalDataError,
  );
  const duplicate = JSON.stringify(payload).replace(
    '"schemaVersion":1',
    '"schemaVersion":1,"schemaVersion":1',
  );
  expect(() => decodeGoalPayload(new TextEncoder().encode(`${duplicate}\n`))).toThrow(
    new SyntaxError("invalid control frame"),
  );
  expect(() => decodeGoalPayload(Uint8Array.from([0xff, 10]))).toThrow(
    new SyntaxError("invalid control frame"),
  );
  expect(() => decodeGoalPayload(new TextEncoder().encode(`${" ".repeat(16385)}{}\n`))).toThrow(
    new TypeError("invalid goal data"),
  );
  expect(() =>
    captureGoalPayload({ ...payload, schemaVersion: Number.MAX_SAFE_INTEGER + 1 }),
  ).toThrow(new TypeError("invalid goal data"));
  let reads = 0;
  expect(() =>
    captureGoalPayload({
      ...payload,
      get goalText() {
        reads++;
        return "unsafe";
      },
    }),
  ).toThrow(new TypeError("invalid goal data"));
  expect(reads).toBe(0);
});

it("goal envelope captures immutable original identity", () => {
  const input = envelope();
  const captured = captureGoalEnvelope(input);
  expect(decodeGoalEnvelope(bytes(input))).toEqual(captured);
  expect(captured).not.toBe(input);
  expect(captured.original.scope).not.toBe(input.original.scope);
  expect(Object.isFrozen(captured.original.scope)).toBe(true);
  expect(Object.isFrozen(captured.package.version)).toBe(true);
  expect(Object.isFrozen(captured.retainedReferences)).toBe(true);
  Object.assign(input.original, { snapshotRef: "changed" });
  Object.assign(input.package.version, { major: 2 });
  expect(captured.original.snapshotRef).toBe("original-snapshot");
  expect(captured.original.historyCutRef).toBe("original-cut");
  expect(captured.package.version.major).toBe(1);
  expect(() => captureGoalEnvelope({ ...input, formatVersion: 2 })).toThrow(
    IncompatibleGoalDataError,
  );
  expect(() =>
    captureGoalEnvelope({ ...input, package: { ...input.package, digest: "bad\0reference" } }),
  ).toThrow(new TypeError("invalid goal data"));
  for (const retainedReferences of [
    ["z", "a"],
    ["a", "a"],
    Array.from({ length: 129 }, (_, index) => String(index).padStart(3, "0")),
  ]) {
    expect(() => captureGoalEnvelope({ ...input, retainedReferences })).toThrow(
      new TypeError("invalid goal data"),
    );
  }
  expect(() => decodeGoalEnvelope(new TextEncoder().encode(`${" ".repeat(32769)}{}\n`))).toThrow(
    new TypeError("invalid goal data"),
  );
});

it("goal progress and stop projections preserve checkpoint ownership", () => {
  const input = captureGoalEnvelope(envelope());
  for (const kind of ["progress", "stop"] as const) {
    expect(reduceGoal(input, observation(kind))).toEqual({
      status: "proposed",
      expectedRevision: "revision",
      progressNote: "Observed useful result",
      projectedPhase: kind === "progress" ? "running" : "stopping",
    });
    for (const change of [
      { workflowId: "other" },
      { sourceRevision: "old" },
      { workId: "sibling" },
    ]) {
      expect(reduceGoal(input, { ...observation(kind), ...change })).toEqual({
        status: "refused",
        reason: "conflict",
      });
    }
  }
  expect(input.payload.checkpointId).toBe("checkpoint");
  expect(input.payload.receiptCursorRef).toBe("cursor");
  expect(input.currentWorkId).toBe("work");
  expect(input.original.snapshotRef).toBe("original-snapshot");
});

it("goal uncertainty and terminal phases refuse unsafe continuation", () => {
  for (const kind of ["progress", "stop", "quiescent", "completion", "uncertain"] as const) {
    expect(reduceGoal(envelope("unknown"), observation(kind))).toEqual({
      status: "refused",
      reason: "uncertainty",
    });
    expect(reduceGoal(envelope("completed"), observation(kind))).toEqual({
      status: "refused",
      reason: "already-terminal",
    });
  }
  expect(reduceGoal(envelope(), observation("uncertain"))).toMatchObject({
    status: "proposed",
    projectedPhase: "unknown",
  });
  expect(reduceGoal(envelope("stopped"), observation("completion"))).toEqual({
    status: "refused",
    reason: "conflict",
  });
});

it("goal resume results require exact workflow and revision bindings", () => {
  const input: EnvelopeV1 = {
    ...envelope(),
    lastResume: {
      requestId: "request",
      sourceRevision: "stopped-revision",
      linkedWorkId: "work",
      admittedRevision: "revision",
    },
  };
  const event: GoalObservation = {
    kind: "resume-result",
    workflowId: "workflow",
    sourceRevision: "stopped-revision",
    workId: "work",
    progressNote: "Admission observed",
    result: { status: "admitted", workflowId: "workflow", workId: "work", revision: "revision" },
  };
  expect(reduceGoal(input, event)).toEqual({
    status: "proposed",
    expectedRevision: "revision",
    progressNote: "Admission observed",
    projectedPhase: "running",
  });
  for (const change of [{ workflowId: "other" }, { workId: "other" }, { revision: "old" }]) {
    expect(reduceGoal(input, { ...event, result: { ...event.result, ...change } })).toEqual({
      status: "refused",
      reason: "conflict",
    });
  }
  expect(reduceGoal(input, { ...event, sourceRevision: "other" })).toEqual({
    status: "refused",
    reason: "conflict",
  });
  expect(reduceGoal({ ...input, lastResume: null }, event)).toEqual({
    status: "refused",
    reason: "conflict",
  });
  expect(reduceGoal({ ...input, payload: { ...input.payload, phase: "unknown" } }, event)).toEqual({
    status: "refused",
    reason: "uncertainty",
  });
  expect(
    reduceGoal({ ...input, payload: { ...input.payload, phase: "completed" } }, event),
  ).toEqual({ status: "refused", reason: "already-terminal" });
});

it("goal permitted observations project without issuing work", () => {
  const stopping = captureGoalEnvelope(envelope("stopping"));
  const stopped = reduceGoal(stopping, observation("quiescent"));
  expect(stopped).toEqual({
    status: "proposed",
    expectedRevision: "revision",
    progressNote: "Observed useful result",
    projectedPhase: "stopped",
  });
  const running = captureGoalEnvelope(envelope());
  expect(reduceGoal(running, observation("completion"))).toEqual({
    status: "proposed",
    expectedRevision: "revision",
    progressNote: "Observed useful result",
    projectedPhase: "completed",
  });
  expect(stopping.currentWorkId).toBe("work");
  expect(stopping.payload.phase).toBe("stopping");
  expect(running.payload.phase).toBe("running");
  expect(running.lastResume).toBeNull();
  expect(reduceGoal(running, observation("quiescent"))).toEqual({
    status: "refused",
    reason: "conflict",
  });
});
