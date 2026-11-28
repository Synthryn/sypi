import { createInterface } from "node:readline";
import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostEnvelope,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type {
  PluginControllerInput,
  PluginObserverPhase,
  PluginTransformInput,
} from "sypi/sdk/hooks";
import type { ContributionDescriptor, ContributionMode } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { Engine } from "./engine.ts";
import { Host } from "./host.ts";
import { Panel, viewDeclaration } from "./panel.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.observation.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;
const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});
const HOOKS = ["prompt-hooks", "context-hooks", "tool-hooks"];
const SETTLE = "settle-hooks";
const observer = (phase: PluginObserverPhase): ContributionDescriptor => ({
  kind: "observer",
  contributionId: `observe-${phase}`,
  phase,
  handler: { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" },
});
const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "hooks",
    name: "hooks",
    description: manifest.commands[0]?.description ?? "Shell hooks and their last runs",
    handler: { id: "hooks", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  hook("prompt-hooks", "message.before_request"),
  hook("context-hooks", "model.before_request"),
  hook("tool-hooks", "tool.before_effect"),
  {
    kind: "controller",
    contributionId: SETTLE,
    phase: "run.before_settle",
    handler: { id: SETTLE, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  observer("tool.completed"),
  observer("tool.failed"),
  observer("run.settled"),
];

const pending = new Map<
  string,
  {
    method: PluginHostMethod;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }
>();
let serial = 0;
let mode: ContributionMode | undefined;
let engine: Engine;
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  const id = `p:shell-hooks-${++serial}`;
  const { promise, resolve, reject } = Promise.withResolvers<PluginHostMethodMap[M]["result"]>();
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`${method}: deadline`));
  }, 10000);
  pending.set(id, {
    method,
    resolve: (value) => resolve(value as PluginHostMethodMap[M]["result"]),
    reject,
    timer,
  });
  try {
    send({ jsonrpc: "2.0", id, method, params } as PluginHostRequest);
  } catch (error) {
    clearTimeout(timer);
    pending.delete(id);
    reject(error);
  }
  return promise;
}
const tracker = trackEffects(request);

async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  await initialized;
  const p = frame.params;
  const reply = (result: Record<string, unknown>) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, invocationId: p.invocationId, ...result },
    } as PluginHostEnvelope);
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    const said = (p.input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
    const output = HOOKS.includes(p.handler.id)
      ? await engine.handle(p.occurrenceId, p.input as unknown as PluginTransformInput)
      : p.handler.id === SETTLE
        ? await engine.settle(p.occurrenceId, p.input as unknown as PluginControllerInput)
        : await engine.command(p.occurrenceId, p.scope, typeof said === "string" ? said : "");
    reply({ status: "completed", output });
  } catch (error) {
    reply({
      status: "failed",
      effects: tracker.effects(p.occurrenceId),
      reason: String(error).slice(0, 1024),
    });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}

/** Running observations by id, so plugin.observe.cancel can stop their commands. */
const observing = new Map<string, AbortController>();
async function observe(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  await initialized;
  const p = frame.params;
  const controller = new AbortController();
  observing.set(p.observationId, controller);
  const reply = (result: Record<string, unknown>) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, observationId: p.observationId, ...result },
    } as PluginHostEnvelope);
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    await engine.observe(p.occurrenceId, p.event, controller.signal);
    reply({ status: controller.signal.aborted ? "cancelled" : "observed" });
  } catch (error) {
    reply({ status: "failed", reason: String(error).slice(0, 1024) });
  } finally {
    observing.delete(p.observationId);
    tracker.finish(p.occurrenceId);
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("Host frame overflow");
    const probe = JSON.parse(line) as { id?: string };
    const waiter = probe.id ? pending.get(probe.id) : undefined;
    const frame = decodePluginHostFrame(Buffer.from(`${line}\n`), {
      direction: "host-to-plugin",
      responseMethod: waiter?.method,
      protocol: { major: 1, minor: 1 },
      features: [...FEATURES],
      contributionMode: mode,
    });
    if (!("method" in frame)) {
      if (!waiter || !probe.id) throw new Error("Unsolicited response");
      clearTimeout(waiter.timer);
      pending.delete(probe.id);
      if ("error" in frame) waiter.reject(new Error(frame.error.message));
      else waiter.resolve(frame.result);
    } else if (frame.method === "plugin.invoke") void invoke(frame).catch(fatal);
    else if (frame.method === "plugin.observe") void observe(frame).catch(fatal);
    else if (frame.method === "plugin.observe.cancel") {
      observing.get(frame.params.observationId)?.abort();
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          observationId: frame.params.observationId,
          status: "accepted",
        },
      });
    } else if (frame.method === "plugin.ping")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, nonce: frame.params.nonce, status: "alive" },
      });
    else if (frame.method === "plugin.cancel")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          invocationId: frame.params.invocationId,
          status: "accepted",
        },
      });
    else if (frame.method === "plugin.shutdown") {
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, status: "accepted" },
      });
      for (const controller of observing.values()) controller.abort();
      process.exit(0);
    }
  } catch (error) {
    fatal(error);
  }
});
lines.on("close", () => process.exit(0));
function fatal(error: unknown) {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  process.exit(2);
}

const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision) throw new Error("Missing trusted bootstrap identity");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  const { instance } = handshake;
  await request("host.ready", { instanceId: instance.instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId: instance.instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.hooks.v1",
        "contribution.observers.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["group", "text"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId: instance.instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described" || !described.results[1])
    throw new Error("Contribution registration refused");
  const host = new Host(instance, tracker.request);
  const panel = new Panel(host, described.results[1]);
  engine = new Engine({
    settings: (occurrenceId, scope) => host.settings(occurrenceId, scope),
    publish: (occurrenceId, scope, config, state, status) =>
      panel.show(occurrenceId, scope, config, state, status),
    workspace: process.env["SYPI_PLUGIN_WORKSPACE"],
  });
  for (const registration of described.results.slice(6))
    await request("host.events.subscribe", {
      instanceId: instance.instanceId,
      registrationId: registration.registrationId,
      expectedRevision: registration.revision,
      remainingMs: 30000,
    });
})();
void initialized.catch(fatal);
