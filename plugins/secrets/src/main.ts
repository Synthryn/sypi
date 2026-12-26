import {
  Pending,
  decodePluginHostFrame,
  hostSender,
  trackEffects,
  type PluginHostJson,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { transformInput } from "@synthryn/sypi/sdk/hooks";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { declarations, HOOKS } from "./declarations.ts";
import { Guard } from "./guard.ts";
import { Host, type Request } from "./host.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;
let serial = 0;
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const pending = new Pending(send);
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => pending.call(`p:secrets-${++serial}`, method, params, 10000);
const tracker = trackEffects(request);
const diagnostic = (error: unknown, severity: "warning" | "error" = "error") => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: {
        instanceId,
        severity,
        code: severity === "error" ? "secrets-failed" : "secrets-limit",
        message,
      },
    });
};
let guard: Guard;
let initialized: Promise<void>;
const cancelled = new Set<string>();
async function handle(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  await initialized;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
    const output = await guard.hook(p.occurrenceId, transformInput(p.input));
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output: output as unknown as PluginHostJson,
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
      } else if (frame.method === "plugin.invoke" && HOOKS.includes(frame.params.handler.id))
        // Not queued: the agent's own requests call these hooks, so they run beside each other.
        void handle(frame).catch((error: unknown) => diagnostic(error));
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
    throw new Error("Missing trusted secrets bootstrap identity/registry revision");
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
      ],
      optionalFeatures: [],
      requiredInteractions: [],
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
  guard = new Guard(new Host(handshake.instance, tracker.request), (message) =>
    diagnostic(message, "warning"),
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
