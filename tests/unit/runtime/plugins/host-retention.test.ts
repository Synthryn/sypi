import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostInstance,
  type PluginHostScope,
} from "../../../../packages/protocol/src/plugin-host-contract.ts";
import { PluginEffectLedger } from "../../../../packages/runtime/src/plugins/effects.ts";
import { PluginHostReservationModel } from "../../../../packages/runtime/src/plugins/host-reservations.ts";
import { PluginHostStateModel } from "../../../../packages/runtime/src/plugins/host-state.ts";
import { ProcessPluginHost } from "../../../../packages/runtime/src/plugins/process-host.ts";

const CALLS = 2000;
const version = { major: 0, minor: 1, patch: 0 };
const pkg = { origin: "fixture", id: "echo", version, digest: "fixture-digest" };
const handler = { id: "echo", inputContract: "json-v1", outputContract: "json-v1" };
const validators = { input: () => true, output: () => true };
const scope: PluginHostScope = {
  runtimeId: randomUUID(),
  historyId: randomUUID(),
  sessionId: randomUUID(),
  profileId: "profile",
  runId: randomUUID(),
  operationId: randomUUID(),
  generation: randomUUID(),
  configRevision: "config",
};
const instance: PluginHostInstance = {
  runtimeId: scope.runtimeId,
  instanceId: randomUUID(),
  profileId: scope.profileId,
  generation: scope.generation,
  configRevision: scope.configRevision,
  stateNamespace: "state",
  package: pkg,
};
const { instanceId } = instance;

const frame = (value: object) =>
  new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);

function active() {
  const ledger = new PluginHostReservationModel();
  const model = new PluginHostStateModel(ledger, instance, 0);
  model.registerHandlerModel(handler, validators);
  model.handshake(
    frame({
      id: "p:0",
      method: "host.handshake",
      params: {
        protocols: [{ major: 1, minor: 0 }],
        applicationVersion: version,
        package: pkg,
        requiredFeatures: ["host.supervision.v1"],
        optionalFeatures: [],
        limits: PLUGIN_HOST_BOOTSTRAP_LIMITS,
      },
    }),
    version,
    { revision: "grants", actions: [] },
    1,
  );
  model.ready(
    frame({ id: "p:1", method: "host.ready", params: { instanceId, status: "ready" } }),
    { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    2,
  );
  model.activateModel();
  return { model, ledger };
}

const queue = (model: PluginHostStateModel, id: string) =>
  model.invoke(id, scope, handler, "input", validators, 120_000, id, 3);
function send(model: PluginHostStateModel, id: string) {
  const request = queue(model, id);
  model.markSent(request.id, 3);
  return request;
}
const answer = (id: string, result: object) => frame({ id, result: { instanceId, ...result } });
const completed = (requestId: string, invocationId: string) =>
  answer(requestId, { invocationId, status: "completed", output: "done" });

it("settled calls give back what they held, however they ended, and only so many are remembered", () => {
  const { model, ledger } = active();
  const before = ledger.snapshot();
  const endings: ((id: string) => void)[] = [
    (id) => model.receive(completed(send(model, id).id, id), 3),
    (id) =>
      model.receive(
        answer(send(model, id).id, {
          invocationId: id,
          status: "failed",
          effects: "none",
          reason: "no",
        }),
        3,
      ),
    (id) =>
      model.receive(
        frame({ id: send(model, id).id, error: { code: -32000, message: "no handler" } }),
        3,
      ),
    (id) => {
      queue(model, id);
      model.cancel(id, scope, "user", 3);
    },
    (id) => model.withdraw(queue(model, id).id),
    (id) => {
      const call = send(model, id);
      model.detachWaiter(id, scope, id);
      model.receive(completed(call.id, id), 3);
    },
  ];
  const outcomes = ["completed", "failed", "unknown", "cancelled", "failed", "completed"];
  for (let index = 0; index < CALLS; index++) {
    endings[index % endings.length]?.(`call-${index}`);
    expect(model.outcome(`call-${index}`)).toBe(outcomes[index % outcomes.length]);
    expect(ledger.snapshot()).toEqual(before);
  }
  expect(model.phase).toBe("active");
  expect(model.hasLiveDeadlines).toBe(false);
  expect(() => model.outcome("call-0")).toThrow("unknown invocation");
});

it("calls a failing plugin leaves behind are given back once, and the plugin can be retired", () => {
  const { model, ledger } = active();
  const call = send(model, "one");
  send(model, "two");
  queue(model, "unsent");
  model.admitPeerRequest("p:open", false);
  model.tick(120_003);
  for (const id of ["one", "two", "unsent"]) expect(model.outcome(id)).toBe("unknown");
  const failed = ledger.snapshot();
  expect(() => model.receive(completed(call.id, "one"), 120_004)).toThrow("late response");
  expect(model.outcome("one")).toBe("unknown");
  expect(ledger.snapshot()).toEqual(failed);
  model.retireModel({
    instanceId,
    generation: instance.generation,
    transportClosed: true,
    handlesClosed: true,
    ownedTreeReconciled: true,
    invocationsReconciled: true,
  });
  model.settlePeerRequest("p:open", false);
  expect(ledger.snapshot()).toEqual({ instances: 0, allocations: 0, bytes: 0 });
});

it("the id of a running or just settled call is refused and the call keeps its outcome", () => {
  const { model, ledger } = active();
  const call = send(model, "call");
  const running = ledger.snapshot();
  expect(() => queue(model, "call")).toThrow("invocation identity unavailable");
  expect(ledger.snapshot()).toEqual(running);
  model.receive(completed(call.id, "call"), 3);
  expect(() => queue(model, "call")).toThrow("invocation identity unavailable");
  expect(model.outcome("call")).toBe("completed");
});

it("what arrives late for a settled call changes nothing", () => {
  const { model, ledger } = active();
  const before = ledger.snapshot();
  const call = send(model, "call");
  const cancellation = model.cancel("call", scope, "user", 3);
  if (!cancellation) throw new Error("a sent call is cancelled over the wire");
  model.markSent(cancellation.id, 3);
  model.receive(answer(call.id, { invocationId: "call", status: "cancelled", effects: "none" }), 3);
  expect(model.outcome("call")).toBe("cancelled");
  model.receive(answer(cancellation.id, { invocationId: "call", status: "accepted" }), 3);
  for (let index = 0; index < CALLS; index++)
    model.receive(completed(send(model, `later-${index}`).id, `later-${index}`), 3);
  const diagnostic = { instanceId, severity: "info", code: "late", message: "still tidying up" };
  model.receive(
    frame({ method: "plugin.diagnostic", params: { ...diagnostic, invocationId: "call" } }),
    3,
  );
  expect(model.phase).toBe("active");
  expect(ledger.snapshot()).toEqual(before);
});

it("answered plugin requests and pings give back what they held", () => {
  const { model, ledger } = active();
  const before = ledger.snapshot();
  for (let index = 0; index < CALLS; index++) {
    const id = `p:request-${index}`;
    expect(model.admitPeerRequest(id, false)).toBe(true);
    expect(() => model.admitPeerRequest(id, false)).toThrow("duplicate peer request");
    model.settlePeerRequest(id, false);
    expect(() => model.admitPeerRequest(id, false)).toThrow("duplicate peer request");
  }
  expect(ledger.snapshot()).toEqual(before);
  for (let index = 1; index <= 100; index++) {
    const now = index * 30_010;
    const ping = model.ping(`nonce-${index}`, now);
    model.markSent(ping.id, now);
    model.receive(answer(ping.id, { nonce: `nonce-${index}`, status: "alive" }), now);
  }
  expect(ledger.snapshot()).toEqual(before);
});

// Answers each call with its input; "repeat" asks the host twice under one id and answers with both replies.
const worker = `
  const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\\n");
  const replies = [];
  let instanceId, call;
  send({ id: "p:handshake", method: "host.handshake", params: {
    protocols: [{ major: 1, minor: 1 }], applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: ${JSON.stringify(pkg)}, requiredFeatures: ["host.supervision.v1", "host.effects.v1"],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 } } });
  const finish = (output) => send({ id: call.id, result: {
    instanceId, invocationId: call.params.invocationId, status: "completed", output } });
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const frame = JSON.parse(line);
    if (frame.id === "p:handshake") {
      instanceId = frame.result.instance.instanceId;
      send({ id: "p:ready", method: "host.ready", params: { instanceId, status: "ready" } });
    } else if (frame.method === "plugin.invoke") {
      call = frame;
      if (frame.params.input !== "repeat") return finish(frame.params.input);
      for (let index = 0; index < 2; index++)
        send({ id: "p:same", method: "host.effect.admit", params: {
          instanceId, occurrenceId: frame.params.occurrenceId, remainingMs: 1000,
          effect: { kind: "desktop.submit", title: "test", body: "body" } } });
    } else if (frame.id === "p:same") {
      replies.push(frame.error ? frame.error.data.kind : "admitted");
      if (replies.length === 2) finish(replies);
    } else if (frame.method === "plugin.ping")
      send({ id: frame.id, result: { instanceId, nonce: frame.params.nonce, status: "alive" } });
    else if (frame.method === "plugin.shutdown") process.exit(0);
  });
`;

async function withWorker(
  run: (host: ProcessPluginHost, ledger: PluginHostReservationModel) => Promise<void>,
) {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-retention-"));
  const ledger = new PluginHostReservationModel();
  const effects = new PluginEffectLedger(
    { current: () => ({ epoch: 0, allowed: true }) },
    {
      "desktop.submit": {
        capMs: 60_000,
        prepare: () => Promise.reject(new Error("never executed")),
      },
    },
  );
  const host = await ProcessPluginHost.start({
    executable: realpathSync(process.execPath),
    argv: ["-e", worker],
    cwd: root,
    env: {},
    stateRoot: root,
    instance,
    grants: { revision: "grants", actions: ["handler.invoke"] },
    readiness: { packageCompatible: true, currentAuthority: true, registrationValidators: true },
    handlers: [{ handler, validators }],
    ledger,
    effects,
    captureOccurrence: (admitted, deadline) => ({
      instance,
      operationId: admitted.operationId,
      runId: admitted.runId,
      deadline,
      purpose: "invocation",
      admittedConfig: { revision: admitted.configRevision },
      registryLease: "lease",
      permissionMode: "declared",
      requestedCapabilities: ["desktop.submit"],
      permissionCeiling: ["desktop.submit"],
    }),
  });
  try {
    await host.ready;
    await run(host, ledger);
  } finally {
    await host.shutdown("failed");
    await host.completed;
    await rm(root, { recursive: true, force: true });
  }
}

it("one worker answers thousands of calls in a row and holds no more afterwards", async () => {
  await withWorker(async (host, ledger) => {
    await host.invoke(randomUUID(), scope, handler, "first");
    const before = ledger.snapshot();
    for (let index = 0; index < CALLS; index++)
      expect(await host.invoke(randomUUID(), scope, handler, index), `call ${index}`).toEqual({
        status: "completed",
        output: index,
      });
    expect(ledger.snapshot()).toEqual(before);
  });
}, 60_000);

it("a plugin request that is refused gets an error answer and the plugin keeps working", async () => {
  await withWorker(async (host) => {
    expect(await host.invoke(randomUUID(), scope, handler, "repeat")).toEqual({
      status: "completed",
      output: ["admitted", "unavailable"],
    });
    expect(await host.invoke(randomUUID(), scope, handler, "after")).toEqual({
      status: "completed",
      output: "after",
    });
  });
});
