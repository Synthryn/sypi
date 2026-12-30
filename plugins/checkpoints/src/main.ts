import {
  Pending,
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { transformInput } from "@synthryn/sypi/sdk/hooks";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { Checkpoints } from "./checkpoints.ts";
import { Consumer, type Request } from "./consumer.ts";
import { Context } from "./context.ts";
import { COMMANDS, declarations, HOOKS, NOTICE, TOOLS } from "./declarations.ts";
import { Hooks } from "./hooks.ts";
import { runTool } from "./tools.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.observation.v1",
] as const;
let serial = 0;
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const pending = new Pending(send);
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => pending.call(`p:checkpoints-${++serial}`, method, params, 10000);
const tracker = trackEffects(request);
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "checkpoints-failed", message },
    });
};
let consumer: Consumer;
let hooks: Hooks;
let context: Context;
let initialized: Promise<void>;
let work = Promise.resolve();
const cancelled = new Set<string>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;
const isHook = (frame: PluginHostRequest) =>
  frame.method === "plugin.invoke" && HOOKS.includes(frame.params.handler.id);

function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return consumer.action(frame.params);
  const id = frame.params.handler.id;
  if (HOOKS.includes(id)) return hooks.handle(occurrenceId, transformInput(frame.params.input));
  if (TOOLS.some((name) => name === id) && frame.method === "plugin.invoke")
    return runTool(id, frame.params.input, frame.params.scope.sessionId, context, (note) =>
      consumer.effect(occurrenceId, { kind: "session.handoff", note }),
    );
  const command = COMMANDS.find((name) => name === id);
  if (!command) throw new Error("Unknown handler");
  return consumer.command(occurrenceId, frame.params.scope, command);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.observe") {
    const p = frame.params;
    const { event } = p;
    try {
      if (event.phase === "session.deleted" && event.context.kind === "session") {
        consumer.checkpoints.store.forget(event.context.sessionId);
        context.forget(event.context.sessionId);
      }
      if (!cancelled.delete(p.observationId) && event.context.kind === "operation") {
        const { scope } = event.context;
        if (event.phase === "run.settled") await consumer.settled(p.occurrenceId, scope);
        else if (event.phase === "tool.finished" && event.relatedId !== null)
          await consumer.finished(p.occurrenceId, scope, event.relatedId);
      }
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: p.instanceId, observationId: p.observationId, status: "observed" },
      });
    } catch (error) {
      diagnostic(error);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          observationId: p.observationId,
          status: "failed",
          reason: String(error).slice(0, 1024),
        },
      });
    }
    return;
  }
  if (frame.method !== "plugin.invoke" && frame.method !== "plugin.view.action") return;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
    const output = await answer(frame, p.occurrenceId);
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output,
      },
    });
  } catch (error) {
    diagnostic(error);
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result:
        frame.method === "plugin.invoke"
          ? {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              effects: tracker.effects(p.occurrenceId),
              reason: String(error).slice(0, 1024),
            }
          : {
              instanceId: p.instanceId,
              invocationId: p.invocationId,
              status: "failed",
              output: null,
            },
    });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}
let buffered: number[] = [];
let contributionMode: ContributionMode | undefined;
process.stdin.on("data", (bytes: Buffer) => {
  try {
    for (const byte of bytes) {
      buffered.push(byte);
      if (buffered.length > 65536) throw new Error("Host frame overflow");
      if (byte !== 10) continue;
      const encoded = Uint8Array.from(buffered);
      buffered = [];
      const probeId = hostFrameId(encoded);
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: pending.method(probeId),
        protocol: { major: 1, minor: 1 },
        features: [...FEATURES],
        contributionMode,
      });
      if (!("method" in frame)) {
        const outcome =
          "error" in frame ? { error: frame.error.message } : { result: frame.result };
        if (!pending.settle(probeId, outcome)) throw new Error("Unsolicited host response");
      } else if (frame.method === "plugin.ping")
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            nonce: frame.params.nonce,
            status: "alive",
          },
        });
      else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        process.exit(0);
      } else if (frame.method === "plugin.cancel" || frame.method === "plugin.observe.cancel") {
        const id =
          frame.method === "plugin.cancel" ? frame.params.invocationId : frame.params.observationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result:
            frame.method === "plugin.cancel"
              ? { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" }
              : { instanceId: frame.params.instanceId, observationId: id, status: "accepted" },
        });
      } else if (frame.method === "host.events.closed") {
        // A closed observer subscription is not resubscribed: the next request still settles.
      } else if ("id" in frame) {
        // A hook runs beside a waiting command: the agent's own tool calls call it.
        if (isHook(frame) || frame.method === "plugin.observe")
          void handle(frame).catch(diagnostic);
        else work = work.then(() => handle(frame)).catch(diagnostic);
      }
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted checkpoints bootstrap identity/registry revision");
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  const dataDirectory = process.env["SYPI_PLUGIN_DATA_DIR"];
  if (!workspace || !dataDirectory) throw new Error("Missing workspace or data folder location");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instanceId = handshake.instance.instanceId;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.hooks.v1",
        "contribution.observers.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "button"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  contributionMode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
  const registration = (id: string) => {
    const found = described.results[declarations.findIndex((item) => item.contributionId === id)];
    if (!found) throw new Error(`Missing checkpoints registration ${id}`);
    return found;
  };
  const checkpoints = new Checkpoints(workspace, dataDirectory);
  consumer = new Consumer(
    handshake.instance,
    tracker.request,
    {
      view: registration("checkpoints-view"),
      notice: registration(NOTICE),
      status: registration("checkpoints-status-view"),
    },
    checkpoints,
  );
  context = new Context(checkpoints.store.directory);
  hooks = new Hooks(checkpoints, context, (occurrenceId, scope) =>
    consumer.settings(occurrenceId, scope),
  );
  for (const id of [
    "checkpoints-run-settled",
    "checkpoints-tool-finished",
    "checkpoints-session-deleted",
  ]) {
    const observer = registration(id);
    await request("host.events.subscribe", {
      instanceId,
      registrationId: observer.registrationId,
      expectedRevision: observer.revision,
      remainingMs: 30000,
    });
  }
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
