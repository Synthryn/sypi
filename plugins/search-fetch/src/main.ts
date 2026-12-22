import {
  Pending,
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostMethodMap,
  isPluginHostPackage,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { WebConsumer, NetworkEffectError, configuration, type Request } from "./consumer.ts";
import { declarations } from "./declarations.ts";
let serial = 0;
let mode: ContributionMode | undefined;
const send = hostSender((line) => process.stdout.write(line));
const pending = new Pending(send);
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  pending.call(
    `p:web-${++serial}`,
    method,
    params,
    method === "host.effect.execute" ? 130000 : 15000,
  );
const cancelled = new Set<string>();
let work = Promise.resolve();
async function invoke(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke") throw new Error("Unsupported invocation");
  const p = frame.params;
  let consumer: WebConsumer | undefined;
  try {
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("Missing or cancelled occurrence");
    const captured = await request("host.configuration.read", {
      instanceId: p.instanceId,
      occurrenceId: p.occurrenceId,
    });
    if (captured.configRevision !== p.scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    consumer = new WebConsumer(p.instanceId, request, configuration(captured.configuration));
    const output = await consumer.invoke(p.occurrenceId, p.handler.id, p.input);
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled; request may have completed");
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
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "failed",
        effects:
          error instanceof NetworkEffectError ? error.effects : (consumer?.effects ?? "none"),
        reason: String(error).slice(0, 1024),
      },
    });
  }
}
const fail = (error: unknown) => {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  process.exit(2);
};
let buffer: number[] = [];
process.stdin.on("data", (bytes: Buffer) => {
  try {
    for (const byte of bytes) {
      buffer.push(byte);
      if (buffer.length > 65536) throw new Error("Host frame overflow");
      if (byte !== 10) continue;
      const encoded = Uint8Array.from(buffer);
      buffer = [];
      const probeId = hostFrameId(encoded);
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: pending.method(probeId),
        protocol: { major: 1, minor: 1 },
        features: [
          "host.supervision.v1",
          "host.effects.v1",
          "host.contributions.v1",
          "host.configuration.v1",
        ],
        contributionMode: mode,
      });
      if (!("method" in frame)) {
        const outcome =
          "error" in frame ? { error: frame.error.message } : { result: frame.result };
        if (!pending.settle(probeId, outcome)) throw new Error("Unsolicited response");
      } else if (frame.method === "plugin.ping")
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "alive" } });
      else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        process.exit(0);
      } else if (frame.method === "plugin.cancel") {
        cancelled.add(frame.params.invocationId);
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "accepted" } });
      } else if ("id" in frame) work = work.then(() => invoke(frame)).catch(fail);
    }
  } catch (error) {
    fail(error);
  }
});
process.stdin.on("end", () => process.exit(0));
const initialized = (async () => {
  const pkg: unknown = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!isPluginHostPackage(pkg) || !revision) throw new Error("Missing trusted bootstrap identity");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [
      "host.supervision.v1",
      "host.effects.v1",
      "host.contributions.v1",
      "host.configuration.v1",
    ],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  const instanceId = handshake.instance.instanceId;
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
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
})();
void initialized.catch(fail);
