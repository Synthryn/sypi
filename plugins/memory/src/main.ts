import {
  Pending,
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  encodePluginHostFrame,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostLimits,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { transformInput } from "@synthryn/sypi/sdk/hooks";
import { MemoryConsumer, type Request } from "../host/consumer.ts";
import { HOOKS, declarations } from "../host/declarations.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.child-work.v1",
  "host.configuration.v1",
  "host.observation.v1",
] as const;

let serial = 0;
let instanceId: string | undefined;
let hostLimits: PluginHostLimits | undefined;
const send = hostSender(
  (line) => process.stdout.write(line),
  () => hostLimits,
);
const pending = new Pending(send);
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => {
  try {
    encodePluginHostFrame(
      { jsonrpc: "2.0", id: `p:memory-${serial + 1}`, method, params } as PluginHostRequest,
      {
        direction: "plugin-to-host",
        protocol: { major: 1, minor: 1 },
        features: [...FEATURES],
        contributionMode,
        limits: hostLimits,
      },
    );
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
  return pending.call(`p:memory-${++serial}`, method, params, 10000);
};
const tracker = trackEffects(request);
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "memory-failed", message },
    });
};
let consumer: MemoryConsumer;
let initialized: Promise<void>;
let work = Promise.resolve();
const cancelled = new Set<string>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;
/** Whether an output can be framed as the answer to a tool call: what is saved must be readable later. */
const outputFits =
  ({ id, params }: Invocation) =>
  (candidate: { result: string }): boolean => {
    try {
      encodePluginHostFrame(
        {
          jsonrpc: "2.0",
          id,
          result: {
            instanceId: params.instanceId,
            invocationId: params.invocationId,
            status: "completed",
            output: candidate,
          },
        },
        {
          direction: "plugin-to-host",
          responseMethod: "plugin.invoke",
          contributionMode,
          limits: hostLimits,
        },
      );
      return true;
    } catch {
      return false;
    }
  };
async function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action")
    return consumer.action(frame.params, outputFits(frame));
  const p = frame.params;
  return HOOKS.includes(p.handler.id)
    ? consumer.hook(occurrenceId, transformInput(p.input))
    : consumer.invoke(
        p.handler.id,
        occurrenceId,
        p.scope,
        p.input,
        outputFits(frame),
        p.remainingMs,
      );
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.observe") {
    const p = frame.params;
    try {
      if (!cancelled.delete(p.observationId)) await consumer.observe(p);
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
  } else if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action") {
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
        // Memory has no event subscriptions.
      } else if ("id" in frame) {
        // A reflection waits inside its command for a child run whose request hooks call this
        // process; hooks and observers must not queue behind it.
        const direct =
          frame.method === "plugin.observe" ||
          (frame.method === "plugin.invoke" && HOOKS.includes(frame.params.handler.id));
        if (direct) void handle(frame).catch(diagnostic);
        else work = work.then(() => handle(frame)).catch(diagnostic);
      }
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
process.stdin.on("end", () => process.exit(0));
initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted memory bootstrap identity/registry revision");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instanceId = handshake.instance.instanceId;
  hostLimits = handshake.limits;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.observers.v1",
        "contribution.hooks.v1",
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
  const view = described.results.at(-1);
  if (!view) throw new Error("Missing memory view registration");
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing workspace identity");
  consumer = new MemoryConsumer(
    handshake.instance,
    tracker.request,
    view,
    (effect) => {
      try {
        encodePluginHostFrame(
          {
            jsonrpc: "2.0",
            id: `p:memory-${serial + 1}`,
            method: "host.effect.admit",
            params: {
              instanceId: handshake.instance.instanceId,
              occurrenceId: "x".repeat(256),
              remainingMs: 5000,
              effect,
            },
          },
          {
            direction: "plugin-to-host",
            protocol: { major: 1, minor: 1 },
            features: [...FEATURES],
            contributionMode,
            limits: hostLimits,
          },
        );
        return true;
      } catch {
        return false;
      }
    },
    workspace,
  );
  for (const [index, descriptor] of declarations.entries()) {
    const registration = described.results[index];
    if (descriptor.kind === "observer" && registration)
      await request("host.events.subscribe", {
        instanceId,
        registrationId: registration.registrationId,
        expectedRevision: registration.revision,
        remainingMs: 30000,
      });
  }
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
