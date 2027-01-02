import { expect, it } from "vitest";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  PLUGIN_HOST_MAX_DEADLINE_MS,
  type PluginHostInstance,
  type PluginHostScope,
} from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { PluginHostStateModel } from "../../../../packages/runtime/src/plugins/host-state.ts";
import {
  PLUGIN_HOST_MODEL_CAPACITY,
  PluginHostReservationModel,
} from "../../../../packages/runtime/src/plugins/host-reservations.ts";

const version = { major: 1, minor: 0, patch: 0 };
const instance: PluginHostInstance = {
  runtimeId: "runtime",
  instanceId: "instance",
  profileId: "profile",
  generation: "generation",
  configRevision: "config",
  stateNamespace: "state",
  package: { origin: "origin", id: "package", version, digest: "digest" },
};
const scope: PluginHostScope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "operation",
  generation: "generation",
  configRevision: "config",
};
const handler = { id: "echo", inputContract: "echo-input", outputContract: "echo-output" };
const frame = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value)}\n`);
const ready = {
  jsonrpc: "2.0",
  id: "p:1",
  method: "host.ready",
  params: { instanceId: "instance", status: "ready" },
};
const readiness = { packageCompatible: true, currentAuthority: true, registrationValidators: true };
const receipt = {
  instanceId: "instance",
  generation: "generation",
  transportClosed: true,
  handlesClosed: true,
  ownedTreeReconciled: true,
  invocationsReconciled: true,
};
const echo = (value: unknown): boolean =>
  value !== null &&
  typeof value === "object" &&
  Object.keys(value).length === 1 &&
  "value" in value &&
  typeof value.value === "string" &&
  new TextEncoder().encode(value.value).length <= 64;
function starting(ledger = new PluginHostReservationModel(), identity = instance) {
  return new PluginHostStateModel(ledger, identity, 0);
}
function handshake(model: PluginHostStateModel) {
  return model.handshake(
    frame({
      jsonrpc: "2.0",
      id: "p:0",
      method: "host.handshake",
      params: {
        protocols: [{ major: 1, minor: 0 }],
        applicationVersion: version,
        package: instance.package,
        requiredFeatures: ["host.supervision.v1"],
        optionalFeatures: [],
        limits: PLUGIN_HOST_BOOTSTRAP_LIMITS,
      },
    }),
    version,
    { revision: "grants", actions: [] },
    1,
  );
}
function active(ledger = new PluginHostReservationModel()) {
  const model = starting(ledger);
  model.registerHandlerModel(handler, { input: echo, output: echo });
  handshake(model);
  model.ready(frame(ready), readiness, 2);
  model.activateModel();
  return model;
}
function invoke(model: PluginHostStateModel, id = "invocation", now = 3) {
  return model.invoke(
    id,
    scope,
    handler,
    { value: "input" },
    { input: echo, output: echo },
    120000,
    "waiter",
    now,
  );
}

it("an invocation may carry a long deadline but never more than the host maximum", () => {
  const send = (remainingMs: number) =>
    active().invoke(
      "long",
      scope,
      handler,
      { value: "input" },
      { input: echo, output: echo },
      remainingMs,
      "waiter",
      3,
    );
  expect(send(PLUGIN_HOST_MAX_DEADLINE_MS).method).toBe("plugin.invoke");
  expect(send(600_000).method).toBe("plugin.invoke");
  expect(() => send(PLUGIN_HOST_MAX_DEADLINE_MS + 1)).toThrow("invalid invocation input");
  expect(() => send(0)).toThrow("invalid invocation input");
});

it("plugin host lifecycle retains reservations until owned retirement is proven", () => {
  const ledger = new PluginHostReservationModel();
  const model = active(ledger);
  const call = invoke(model);
  model.markSent(call.id, 4);
  model.fail(5);
  model.tick(5005);
  expect(model.phase).toBe("cleanup-incomplete");
  expect(model.outcome("invocation")).toBe("unknown");
  expect(ledger.snapshot().instances).toBe(1);
  expect(() => model.retireModel({ ...receipt, ownedTreeReconciled: false })).toThrow(
    "model retirement incomplete",
  );
  expect(() => model.retireModel({ ...receipt, generation: "other-generation" })).toThrow(
    "model retirement incomplete",
  );
  expect(ledger.snapshot().instances).toBe(1);
  model.retireModel(receipt);
  expect(model.phase).toBe("stopped");
  expect(ledger.snapshot()).toEqual({ instances: 0, allocations: 0, bytes: 0 });
  expect(() => model.retireModel(receipt)).toThrow("model retirement incomplete");
  expect(starting(ledger, { ...instance, instanceId: "other" }).phase).toBe("starting");
});

it("host readiness refuses noise, out-of-order and unavailable authority with a compatible control", () => {
  const early = starting();
  expect(() => early.ready(frame(ready), readiness, 1)).toThrow("ready out of order");
  expect(early.phase).toBe("draining");
  const noise = starting();
  expect(() =>
    noise.handshake(
      new TextEncoder().encode("noise\n"),
      version,
      { revision: "r", actions: [] },
      1,
    ),
  ).toThrow("invalid control frame");
  expect(noise.phase).toBe("draining");
  const unavailable = starting();
  handshake(unavailable);
  expect(
    unavailable.ready(frame(ready), { ...readiness, currentAuthority: false }, 2),
  ).toMatchObject({ result: { status: "rejected" } });
  expect(() => unavailable.activateModel()).toThrow("invalid host lifecycle transition");
  const compatible = active();
  expect(compatible.phase).toBe("active");
  expect(() =>
    compatible.invoke(
      "bad",
      { ...scope, generation: "old" },
      handler,
      { value: "input" },
      { input: echo, output: echo },
      100,
      "waiter",
      3,
    ),
  ).toThrow("invocation identity unavailable");
  expect(() =>
    compatible.invoke(
      "bad",
      scope,
      { ...handler, id: "missing" },
      { value: "input" },
      { input: echo, output: echo },
      100,
      "waiter",
      3,
    ),
  ).toThrow("unknown handler");
  expect(() =>
    compatible.invoke(
      "bad",
      scope,
      { ...handler, inputContract: "stale" },
      { value: "input" },
      { input: echo, output: echo },
      100,
      "waiter",
      3,
    ),
  ).toThrow("stale handler contract");
  expect(invoke(compatible)).toMatchObject({ method: "plugin.invoke", params: { scope } });
});

it("host cancellation keeps shared waiters and accepted cancellation is not terminal", () => {
  const model = active();
  const call = invoke(model);
  model.markSent(call.id, 4);
  model.attachWaiter("invocation", scope, "other-waiter");
  model.detachWaiter("invocation", scope, "waiter");
  expect(model.outcome("invocation")).toBe("pending");
  expect(() =>
    model.cancel("invocation", { ...scope, operationId: "unrelated" }, "user", 5),
  ).toThrow("cancellation ownership mismatch");
  const cancellation = model.cancel("invocation", scope, "revoked", 6);
  if (!cancellation) throw new Error("sent invocation must need cancellation transport");
  model.markSent(cancellation.id, 7);
  expect(
    model.receive(
      frame({
        jsonrpc: "2.0",
        id: cancellation.id,
        result: { instanceId: "instance", invocationId: "invocation", status: "accepted" },
      }),
      8,
    ),
  ).toBe("response");
  expect(model.outcome("invocation")).toBe("pending");
  model.receive(
    frame({
      jsonrpc: "2.0",
      id: call.id,
      result: {
        instanceId: "instance",
        invocationId: "invocation",
        status: "completed",
        output: { value: "late" },
      },
    }),
    9,
  );
  expect(model.outcome("invocation")).toBe("unknown");
  expect(() =>
    model.receive(
      frame({
        jsonrpc: "2.0",
        id: call.id,
        result: {
          instanceId: "instance",
          invocationId: "invocation",
          status: "completed",
          output: { value: "late" },
        },
      }),
      10,
    ),
  ).toThrow("invalid plugin host frame");
  const unsent = active();
  invoke(unsent);
  expect(unsent.cancel("invocation", scope, "user", 4)).toBeUndefined();
  expect(unsent.outcome("invocation")).toBe("cancelled");
  const shared = starting();
  shared.attachInitializationWaiter("one");
  shared.attachInitializationWaiter("two");
  shared.detachInitializationWaiter("one");
  handshake(shared);
  shared.ready(frame(ready), readiness, 2);
  expect(shared.phase).toBe("ready");
  shared.drain("revoked", 3);
  expect(() => shared.retireModel(receipt)).toThrow("model retirement incomplete");
  shared.detachInitializationWaiter("two");
  shared.retireModel(receipt);
  expect(shared.phase).toBe("stopped");
});

it("host crossing ping responses consume only their bounded shutdown tombstone", () => {
  for (const pingFirst of [true, false]) {
    const model = active();
    const ping = model.ping("nonce", 30002);
    model.markSent(ping.id, 30003);
    const shutdown = model.shutdown("drained", 30004);
    model.markSent(shutdown.id, 30005);
    const pong = frame({
      jsonrpc: "2.0",
      id: ping.id,
      result: { instanceId: "instance", nonce: "nonce", status: "alive" },
    });
    const accepted = frame({
      jsonrpc: "2.0",
      id: shutdown.id,
      result: { instanceId: "instance", status: "accepted" },
    });
    const responses = [
      model.receive(pingFirst ? pong : accepted, 30006),
      model.receive(pingFirst ? accepted : pong, 30007),
    ];
    expect(responses).toEqual(
      pingFirst ? ["superseded-ping", "response"] : ["response", "superseded-ping"],
    );
    expect(model.phase).toBe("draining");
    expect(model.ledger.snapshot().instances).toBe(1);
    expect(() => model.receive(pong, 30009)).toThrow("invalid superseded ping");
  }
  const mismatch = active();
  const ping = mismatch.ping("nonce", 30002);
  mismatch.markSent(ping.id, 30003);
  mismatch.shutdown("drained", 30004);
  expect(() =>
    mismatch.receive(
      frame({
        jsonrpc: "2.0",
        id: ping.id,
        result: { instanceId: "instance", nonce: "wrong", status: "alive" },
      }),
      30005,
    ),
  ).toThrow("invalid superseded ping");
});

it("host control deadlines and reservation failure preserve unknown ownership", () => {
  const model = active();
  const call = invoke(model);
  model.markSent(call.id, 4);
  const cancellation = model.cancel("invocation", scope, "deadline", 5);
  expect(cancellation).toHaveProperty("method", "plugin.cancel");
  model.tick(2005);
  expect(model.outcome("invocation")).toBe("unknown");
  expect(model.ledger.snapshot().instances).toBe(1);
  const startup = starting();
  handshake(startup);
  startup.tick(10000);
  expect(startup.phase).toBe("draining");
  const ledger = new PluginHostReservationModel({
    ...PLUGIN_HOST_MODEL_CAPACITY,
    protocolBytes: 400,
    protocolBytesPerInstance: 400,
  });
  const crowded = active(ledger);
  const ping = crowded.ping("nonce", 30002);
  crowded.markSent(ping.id, 30003);
  ledger.allocate("instance", "pressure", "protocol", 200);
  expect(() => crowded.shutdown("drained", 30004)).toThrow("resource capacity unavailable");
  expect(crowded.phase).toBe("draining");
  ledger.releaseAllocation("instance", "pressure");
  const shutdown = crowded.shutdown("drained", 30005);
  expect(shutdown.id).not.toBe(ping.id);
  crowded.tick(35004);
  expect(crowded.phase).toBe("cleanup-incomplete");
});

it("host reservations do not cap how many plugins run, for one profile or overall", () => {
  const ledger = new PluginHostReservationModel();
  const ids = Array.from({ length: 300 }, (_, index) => `instance-${index}`);
  for (const instanceId of ids) ledger.reserve({ ...instance, instanceId });
  ledger.reserve({ ...instance, instanceId: "elsewhere", profileId: "other-profile" });
  expect(ledger.snapshot().instances).toBe(301);
  expect(() => ledger.reserve({ ...instance, instanceId: "instance-0" })).toThrow(
    "invalid or duplicate instance",
  );
});

it("host aggregate reservations charge retained buffers and full replacement copies", () => {
  const ledger = new PluginHostReservationModel({
    ...PLUGIN_HOST_MODEL_CAPACITY,
    observers: 1,
    cacheBytes: 100,
    cacheBytesPerAllocation: 100,
  });
  ledger.reserve(instance);
  ledger.reserve({ ...instance, instanceId: "other", profileId: "other-profile" });
  ledger.allocate("instance", "observer", "observer", 10);
  expect(() => ledger.allocate("other", "observer-two", "observer", 1)).toThrow(
    "resource capacity unavailable",
  );
  expect(() => ledger.releaseAllocation("other", "observer")).toThrow(
    "allocation ownership mismatch",
  );
  ledger.releaseAllocation("instance", "observer");
  ledger.allocate("other", "observer-two", "observer", 1);
  ledger.allocate("instance", "old-view", "cache", 60);
  expect(() => ledger.allocate("instance", "replacement", "cache", 60)).toThrow(
    "resource capacity unavailable",
  );
  expect(ledger.snapshot().allocations).toBe(2);
  ledger.releaseAllocation("instance", "old-view");
  ledger.allocate("instance", "replacement", "cache", 60);
  expect(() => ledger.releaseAllocation("instance", "old-view")).toThrow(
    "allocation ownership mismatch",
  );
  const staged = new PluginHostReservationModel({
    ...PLUGIN_HOST_MODEL_CAPACITY,
    stagedRecords: 1,
  });
  staged.stageDemand(instance);
  expect(staged.snapshot().instances).toBe(0);
  expect(() => staged.stageDemand({ ...instance, instanceId: "other" })).toThrow(
    "resource capacity unavailable",
  );
  staged.retireStagedDemand("instance");
  staged.stageDemand({ ...instance, instanceId: "other" });
  expect(staged.snapshot().allocations).toBe(1);
});

it("host dispatch retires queued revoked and failed work without sending it", () => {
  const revoked = active();
  const queued = invoke(revoked);
  const shutdown = revoked.shutdown("revoked", 4);
  expect(revoked.outcome("invocation")).toBe("cancelled");
  expect(() => revoked.markSent(queued.id, 5)).toThrow("unknown outgoing request");
  expect(revoked.markSent(shutdown.id, 6)).toMatchObject({ method: "plugin.shutdown" });
  expect(revoked.ledger.snapshot().instances).toBe(1);
  const failed = active();
  const unsent = invoke(failed);
  failed.fail(4);
  expect(failed.outcome("invocation")).toBe("unknown");
  expect(() => failed.markSent(unsent.id, 5)).toThrow("unknown outgoing request");
  expect(failed.ledger.snapshot().instances).toBe(1);
  const sent = active();
  const call = invoke(sent);
  sent.markSent(call.id, 4);
  sent.fail(5);
  expect(sent.outcome("invocation")).toBe("unknown");
  expect(() => sent.markSent(call.id, 6)).toThrow("expired or duplicate send");
  const permitted = active();
  const valid = invoke(permitted);
  expect(permitted.markSent(valid.id, 4)).toMatchObject({ method: "plugin.invoke" });
  permitted.receive(
    frame({
      jsonrpc: "2.0",
      id: valid.id,
      result: {
        instanceId: "instance",
        invocationId: "invocation",
        status: "completed",
        output: { value: "done" },
      },
    }),
    5,
  );
  expect(permitted.outcome("invocation")).toBe("completed");
});

it("a withdrawn invocation ends failed, holds nothing and leaves the host serving", () => {
  const model = active();
  const empty = model.ledger.snapshot();
  const refused = invoke(model, "refused");
  model.withdraw(refused.id);
  expect(model.outcome("refused")).toBe("failed");
  expect(model.ledger.snapshot()).toEqual(empty);
  expect(() => model.markSent(refused.id, 4)).toThrow("unknown outgoing request");
  // Its deadline passing is not a missed answer: the host stays active.
  model.tick(200000);
  expect(model.phase).toBe("active");
  const next = invoke(model, "next", 200001);
  expect(model.markSent(next.id, 200002)).toMatchObject({ method: "plugin.invoke" });
});

it("only an unsent invocation can be withdrawn, and a refusal changes nothing", () => {
  const model = active();
  const call = invoke(model);
  model.markSent(call.id, 4);
  const before = model.ledger.snapshot();
  expect(() => model.withdraw(call.id)).toThrow("only an unsent invocation can be withdrawn");
  expect(model.outcome("invocation")).toBe("pending");
  expect(model.ledger.snapshot()).toEqual(before);
  expect(() => model.withdraw("missing")).toThrow("unknown outgoing request");
  const idle = active();
  const shutdown = idle.shutdown("revoked", 4);
  const held = idle.ledger.snapshot();
  expect(() => idle.withdraw(shutdown.id)).toThrow("only an unsent invocation can be withdrawn");
  expect(idle.ledger.snapshot()).toEqual(held);
  expect(idle.markSent(shutdown.id, 5)).toMatchObject({ method: "plugin.shutdown" });
});

it("host noncancelling drain preserves admitted work before bounded shutdown", () => {
  const model = active();
  const call = model.invoke(
    "invocation",
    scope,
    handler,
    { value: "input" },
    { input: echo, output: echo },
    60000,
    "waiter",
    3,
  );
  model.markSent(call.id, 4);
  model.drain("drained", 10);
  expect(() => invoke(model, "new", 11)).toThrow("invocation identity unavailable");
  expect(() => model.shutdown("drained", 12)).toThrow("references not drained");
  model.tick(5010);
  expect(model.phase).toBe("draining");
  expect(model.outcome("invocation")).toBe("pending");
  model.receive(
    frame({
      jsonrpc: "2.0",
      id: call.id,
      result: {
        instanceId: "instance",
        invocationId: "invocation",
        status: "completed",
        output: { value: "drained" },
      },
    }),
    5011,
  );
  expect(model.outcome("invocation")).toBe("completed");
  const shutdown = model.shutdown("drained", 5012);
  model.markSent(shutdown.id, 5013);
  model.receive(
    frame({
      jsonrpc: "2.0",
      id: shutdown.id,
      result: { instanceId: "instance", status: "accepted" },
    }),
    5014,
  );
  model.tick(10011);
  expect(model.phase).toBe("draining");
  model.tick(10012);
  expect(model.phase).toBe("cleanup-incomplete");
  const queued = active();
  const admitted = invoke(queued);
  queued.drain("drained", 4);
  expect(queued.markSent(admitted.id, 6000)).toMatchObject({
    method: "plugin.invoke",
    params: { remainingMs: 114003 },
  });
});

it("host repeated acknowledged cancellation cannot renew the first grace deadline", () => {
  const model = active();
  const call = invoke(model);
  model.markSent(call.id, 4);
  const first = model.cancel("invocation", scope, "user", 10);
  if (!first) throw new Error("sent call requires cancellation request");
  model.markSent(first.id, 11);
  const accepted = (id: string) =>
    frame({
      jsonrpc: "2.0",
      id,
      result: { instanceId: "instance", invocationId: "invocation", status: "accepted" },
    });
  model.receive(accepted(first.id), 12);
  const repeated = model.cancel("invocation", scope, "revoked", 1000);
  if (!repeated) throw new Error("pending sent call requires repeated transport request");
  expect(repeated.id).not.toBe(first.id);
  model.markSent(repeated.id, 1001);
  model.receive(accepted(repeated.id), 1002);
  model.tick(2009);
  expect(model.outcome("invocation")).toBe("pending");
  model.tick(2010);
  expect(model.outcome("invocation")).toBe("unknown");
  expect(model.ledger.snapshot().instances).toBe(1);
  const timely = active();
  const original = invoke(timely);
  timely.markSent(original.id, 4);
  const cancellation = timely.cancel("invocation", scope, "user", 10);
  if (!cancellation) throw new Error("sent call requires cancellation request");
  timely.markSent(cancellation.id, 11);
  timely.receive(accepted(cancellation.id), 12);
  timely.receive(
    frame({
      jsonrpc: "2.0",
      id: original.id,
      result: {
        instanceId: "instance",
        invocationId: "invocation",
        status: "cancelled",
        effects: "none",
      },
    }),
    13,
  );
  timely.tick(2010);
  expect(timely.outcome("invocation")).toBe("cancelled");
  expect(timely.phase).toBe("active");
});

it("plugin request saturation retains cancellation control and duplicate identity fences", () => {
  const model = active();
  for (let index = 0; index < 6; index++) model.admitPeerRequest(`p:effect-${index}`, false);
  expect(model.admitPeerRequest("p:overflow", false)).toBe(false);
  model.admitPeerRequest("p:cancel", true);
  model.settlePeerRequest("p:cancel", true);
  expect(() => model.admitPeerRequest("p:cancel", true)).toThrow("duplicate");
  model.settlePeerRequest("p:effect-0", false);
  model.admitPeerRequest("p:permitted", false);
  for (let index = 1; index < 6; index++) model.settlePeerRequest(`p:effect-${index}`, false);
  model.settlePeerRequest("p:permitted", false);
  model.fail(4);
  model.retireModel(receipt);
});

it("the handshake offers no feature the state model does not implement", () => {
  const model = starting();
  const result = model.handshake(
    frame({
      jsonrpc: "2.0",
      id: "p:0",
      method: "host.handshake",
      params: {
        protocols: [{ major: 1, minor: 1 }],
        applicationVersion: version,
        package: instance.package,
        requiredFeatures: ["host.supervision.v1"],
        optionalFeatures: ["host.effects.v1", "host.observation.v1", "host.contributions.v1"],
        limits: PLUGIN_HOST_BOOTSTRAP_LIMITS,
      },
    }),
    version,
    { revision: "grants", actions: [] },
    1,
  );
  expect(result).toMatchObject({ result: { features: ["host.supervision.v1"] } });
  expect(model.decodeContext.features).toEqual(["host.supervision.v1"]);
});

it("waits on children do not use up the six open requests", () => {
  const model = active();
  for (let i = 0; i < 10; i++) expect(model.admitPeerRequest(`await-${i}`, false, true)).toBe(true);
  for (let i = 0; i < 6; i++) expect(model.admitPeerRequest(`work-${i}`, false)).toBe(true);
  expect(model.admitPeerRequest("work-6", false)).toBe(false);
});
