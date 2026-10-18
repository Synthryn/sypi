import { expect, it } from "vitest";
import {
  PluginHooksState,
  pluginTransformFailureDisposition,
  type PluginHookAdmission,
  type PluginHookLiveState,
} from "./hooks-state.ts";

const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const handler = { id: "controller", inputContract: "input", outputContract: "output" };
const current: PluginHookLiveState = {
  stopEpoch: "stop-1",
  revocationEpoch: "revocation-1",
  eligibilityEpoch: "eligibility-1",
  active: true,
  authorityValid: true,
  referencesRetained: true,
  stopped: false,
  revoked: false,
  disabled: false,
  disposed: false,
  callbackActive: false,
  unknownOutcome: false,
};
function admitted(): PluginHookAdmission {
  return {
    scope: { ...scope },
    order: [
      {
        registrationId: "second",
        handler: { id: "second", inputContract: "in", outputContract: "out" },
        generation: "second-generation",
        phase: "message.before_request",
      },
      {
        registrationId: "first",
        handler: { id: "first", inputContract: "in", outputContract: "out" },
        generation: "first-generation",
        phase: "message.before_request",
      },
      {
        registrationId: "controller",
        handler: { ...handler },
        generation: "controller-generation",
        phase: "run.before_settle",
      },
    ],
    policy: {
      deadlineMs: 1000,
      transformerFailure: "skip-transform",
      observerFailure: "record",
      maxDepth: 8,
      maxContinuations: 32,
    },
  };
}
function capture(value = admitted()): PluginHooksState {
  const state = PluginHooksState.capture(value);
  if (!state) throw new Error("valid admission rejected");
  return state;
}
function pending(state: PluginHooksState, id = "continuation", live = current) {
  const result = state.createContinuation(
    id,
    handler,
    { kind: "provider-complete", requestId: `request-${id}` },
    live,
  );
  if (result.status !== "created") throw new Error(`continuation rejected: ${result.status}`);
  return result.record;
}

it("hook contracts fence stale continuations and preserve explicit phase order", () => {
  const source = admitted();
  const state = capture(source);
  const reordered = { ...source, order: source.order.toReversed() };
  expect(state.ordered("message.before_request").map((entry) => entry.registrationId)).toEqual([
    "second",
    "first",
  ]);
  expect(
    capture(reordered)
      .ordered("message.before_request")
      .map((entry) => entry.registrationId),
  ).toEqual(["first", "second"]);
  expect(Object.isFrozen(state.snapshot.scope)).toBe(true);
  expect(Object.isFrozen(state.snapshot.order[0]?.handler)).toBe(true);
  expect(state.snapshot.scope).not.toBe(source.scope);
  expect(PluginHooksState.capture({ ...source, policy: { deadlineMs: 1000 } })).toBeUndefined();
  expect(
    PluginHooksState.capture({ ...source, policy: { ...source.policy, maxDepth: 9 } }),
  ).toBeUndefined();
  expect(
    PluginHooksState.capture({ ...source, policy: { ...source.policy, maxContinuations: 33 } }),
  ).toBeUndefined();
  expect(
    PluginHooksState.capture({ ...source, order: [source.order[0], source.order[0]] }),
  ).toBeUndefined();

  const record = pending(state);
  expect(
    state.consume(
      { ...record, scope: { ...scope, profileId: "foreign" } },
      { decision: "continue", instruction: "next" },
      current,
    ),
  ).toEqual({ status: "refused", reason: "stale" });
  expect(
    state.consume(
      { ...record, handler: { ...handler, outputContract: "foreign" } },
      { decision: "settle" },
      current,
    ),
  ).toEqual({ status: "refused", reason: "stale" });
  const consumed = state.consume(record, { decision: "continue", instruction: "next" }, current);
  expect(consumed).toMatchObject({
    status: "consumed",
    suggestion: { decision: "continue", instruction: "next" },
    record: { state: "consumed", depth: 0, ordinal: 0 },
  });
  expect(
    state.consume(record, { decision: "continue", instruction: "duplicate" }, current),
  ).toEqual({ status: "refused", reason: "stale" });
  expect(state.createContinuation("reused-cause", handler, record.cause, current)).toEqual({
    status: "refused",
    reason: "stale",
  });
  const next = state.createContinuation(
    "next",
    handler,
    { kind: "controller", continuationId: record.continuationId },
    current,
  );
  expect(next).toMatchObject({ status: "created", record: { depth: 1, ordinal: 1 } });
  if (next.status !== "created") throw new Error("missing next continuation");
  expect(state.consume(next.record, { decision: "settle" }, current)).toMatchObject({
    status: "consumed",
    suggestion: { decision: "settle" },
  });
  expect(
    state.createContinuation(
      "resurrect",
      handler,
      { kind: "tools-complete", batchId: "batch" },
      current,
    ),
  ).toEqual({ status: "refused", reason: "settled" });
});

it("continuation refusal is terminal across stop, revocation, eligibility and disposal fences", () => {
  const changes: readonly [Partial<PluginHookLiveState>, string][] = [
    [{ stopEpoch: "stop-2" }, "stale"],
    [{ revocationEpoch: "revocation-2" }, "stale"],
    [{ eligibilityEpoch: "eligibility-2" }, "stale"],
    [{ stopped: true }, "cancelled"],
    [{ revoked: true }, "revoked"],
    [{ disabled: true }, "disabled"],
    [{ disposed: true }, "disposed"],
    [{ active: false }, "settled"],
    [{ authorityValid: false }, "revoked"],
    [{ referencesRetained: false }, "disabled"],
    [{ unknownOutcome: true }, "unknown-outcome"],
  ];
  for (const [change, reason] of changes) {
    const state = capture();
    const record = pending(state);
    expect(
      state.consume(
        record,
        { decision: "continue", instruction: "next" },
        { ...current, ...change },
      ),
    ).toEqual({ status: "refused", reason });
    expect(state.consume(record, { decision: "continue", instruction: "late" }, current)).toEqual({
      status: "refused",
      reason: "stale",
    });
    expect(
      state.createContinuation(
        "fresh-id",
        handler,
        { kind: "tools-complete", batchId: "fresh-batch" },
        current,
      ),
    ).toEqual({ status: "refused", reason: "settled" });
  }
  const independent = capture();
  expect(independent.consume(pending(independent), { decision: "settle" }, current)).toMatchObject({
    status: "consumed",
  });
});

it("controller limits and blocking reentry refuse without callback execution or implicit continuation", () => {
  const source = admitted();
  const limited = capture({
    ...source,
    policy: { ...source.policy, maxDepth: 0, maxContinuations: 0 },
  });
  expect(
    limited.consume(pending(limited), { decision: "continue", instruction: "again" }, current),
  ).toEqual({ status: "refused", reason: "limit" });
  const canSettle = capture({
    ...source,
    policy: { ...source.policy, maxDepth: 0, maxContinuations: 0 },
  });
  expect(canSettle.consume(pending(canSettle), { decision: "settle" }, current)).toMatchObject({
    status: "consumed",
  });
  const state = capture();
  expect(
    state.createContinuation(
      "nested",
      handler,
      { kind: "provider-complete", requestId: "request" },
      { ...current, callbackActive: true },
    ),
  ).toEqual({ status: "refused", reason: "reentry" });
  const record = pending(state);
  expect(
    state.consume(record, { decision: "continue", instruction: "again", scope }, current),
  ).toEqual({ status: "refused", reason: "invalid-output" });
  expect(state.consume(record, { decision: "settle" }, current)).toEqual({
    status: "refused",
    reason: "stale",
  });
  expect(pluginTransformFailureDisposition(source.policy, "timeout")).toBe("skip-transform");
  expect(
    pluginTransformFailureDisposition(
      { ...source.policy, transformerFailure: "abort-phase" },
      "timeout",
    ),
  ).toBe("abort-phase");
  expect(pluginTransformFailureDisposition(source.policy, "cancelled")).toBe("abort-phase");
  expect(pluginTransformFailureDisposition(source.policy, "disposed")).toBe("abort-phase");
});
