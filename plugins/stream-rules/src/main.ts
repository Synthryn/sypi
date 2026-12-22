import { createInterface } from "node:readline";
import {
  Pending,
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostEnvelope,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { streamWatchInput, transformInput } from "@synthryn/sypi/sdk/hooks";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { HOOKS, OBSERVER, declarations } from "./declarations.ts";
import { Engine } from "./engine.ts";
import { Host } from "./host.ts";
import { Panel } from "./panel.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.observation.v1",
] as const;

let serial = 0;
let mode: ContributionMode | undefined;
let engine: Engine;
const send = hostSender((line) => process.stdout.write(line));
const pending = new Pending(send);
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  return pending.call(`p:stream-rules-${++serial}`, method, params, 10000);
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
    const output =
      p.handler.id === "watch-stream"
        ? await engine.watch(p.occurrenceId, streamWatchInput(p.input))
        : HOOKS.includes(p.handler.id)
          ? await engine.handle(p.occurrenceId, transformInput(p.input))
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

async function observe(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  await initialized;
  const { instanceId, observationId, event } = frame.params;
  if (event.context.kind === "session") engine.end(event.context.sessionId);
  send({
    jsonrpc: "2.0",
    id: frame.id,
    result: { instanceId, observationId, status: "observed" },
  });
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("Host frame overflow");
    const probeId = hostFrameId(line);
    const frame = decodePluginHostFrame(Buffer.from(`${line}\n`), {
      direction: "host-to-plugin",
      responseMethod: pending.method(probeId),
      protocol: { major: 1, minor: 1 },
      features: [...FEATURES],
      contributionMode: mode,
    });
    if (!("method" in frame)) {
      const outcome = "error" in frame ? { error: frame.error.message } : { result: frame.result };
      if (!pending.settle(probeId, outcome)) throw new Error("Unsolicited response");
    } else if (frame.method === "plugin.invoke") void invoke(frame).catch(fatal);
    else if (frame.method === "plugin.observe") void observe(frame).catch(fatal);
    else if (frame.method === "plugin.observe.cancel")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          observationId: frame.params.observationId,
          status: "accepted",
        },
      });
    else if (frame.method === "plugin.ping")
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
  const observer =
    described.results[declarations.findIndex((item) => item.contributionId === OBSERVER)];
  if (!observer) throw new Error("Observer registration refused");
  await request("host.events.subscribe", {
    instanceId: instance.instanceId,
    registrationId: observer.registrationId,
    expectedRevision: observer.revision,
    remainingMs: 30000,
  });
  const host = new Host(instance, tracker.request);
  const panel = new Panel(host, described.results[1]);
  engine = new Engine({
    settings: (occurrenceId, scope) => host.settings(occurrenceId, scope),
    ask: (occurrenceId, text, ms) => host.ask(occurrenceId, text, ms),
    publish: (occurrenceId, scope, config, state, status) =>
      panel.show(occurrenceId, scope, config, state, status),
    workspace: process.env["SYPI_PLUGIN_WORKSPACE"],
  });
})();
void initialized.catch(fatal);
