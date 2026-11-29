import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { GoalConsumer, type Request } from "../host/consumer.ts";
import { declarations } from "../host/declarations.ts";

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
let instanceId: string | undefined;
let contributionMode: ContributionMode | undefined;
let consumer: GoalConsumer;
let work = Promise.resolve();
const cancelled = new Set<string>();
const send = hostSender((line) => process.stdout.write(line));
// ES2022 does not include Promise.withResolvers.
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:goal-${++serial}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method}: deadline; not retried`));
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
  });
const tracker = trackEffects(request);
const diagnostic = (error: unknown) => {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
};
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke") throw new Error(`Unsupported goal method: ${frame.method}`);
  const p = frame.params;
  try {
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("Missing or cancelled admitted invocation");
    const output =
      p.handler.id === "goal"
        ? await consumer.command(p.occurrenceId, p.scope, p.input)
        : p.handler.id === "goal-checkpoint"
          ? await consumer.checkpoint(p.occurrenceId, p.scope, p.input)
          : p.handler.id === "goal-run"
            ? await consumer.run(p.occurrenceId, p.scope, p.input)
            : (() => {
                throw new Error("Unknown goal handler");
              })();
    if (cancelled.delete(p.invocationId))
      throw new Error("Cancelled; checkpoint may already be persisted");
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
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects: tracker.effects(p.occurrenceId),
        reason: String(error).slice(0, 1024),
      },
    });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}
let buffered: number[] = [];
process.stdin.on("data", (bytes: Buffer) => {
  try {
    for (const byte of bytes) {
      buffered.push(byte);
      if (buffered.length > 65536) throw new Error("Host frame overflow");
      if (byte !== 10) continue;
      const encoded = Uint8Array.from(buffered);
      buffered = [];
      const probe = JSON.parse(Buffer.from(encoded).toString("utf8")) as { id?: string };
      const waiter = probe.id ? pending.get(probe.id) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: waiter?.method,
        protocol: { major: 1, minor: 1 },
        features: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
        contributionMode,
      });
      if (!("method" in frame)) {
        if (!waiter || !probe.id) throw new Error("Unsolicited host response");
        clearTimeout(waiter.timer);
        pending.delete(probe.id);
        if ("error" in frame) waiter.reject(new Error(frame.error.message));
        else waiter.resolve(frame.result);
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
      } else if (frame.method === "plugin.cancel") {
        cancelled.add(frame.params.invocationId);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            invocationId: frame.params.invocationId,
            status: "accepted",
          },
        });
      } else if ("id" in frame) work = work.then(() => handle(frame)).catch(diagnostic);
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
process.stdin.on("end", () => process.exit(0));
const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted goal bootstrap identity/registry revision");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [
      "host.supervision.v1",
      "host.effects.v1",
      "host.contributions.v1",
      "host.child-work.v1",
    ],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instanceId = handshake.instance.instanceId;
  await request("host.ready", { instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
      optionalFeatures: [],
      requiredInteractions: ["text"],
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
  const view = described.results[1];
  if (!view) throw new Error("Missing goal progress view registration");
  consumer = new GoalConsumer(handshake.instance, tracker.request, view);
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
