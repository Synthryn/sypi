import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { declarations, LIST, RUN } from "./declarations.ts";
import { Host, type Request } from "./host.ts";
import { Pending } from "./pending.ts";
import { listTools, runCustom, type Locations } from "./run.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;
const pending = new Pending();
let serial = 0;
let instanceId: string | undefined;
let contributionMode: ContributionMode | undefined;
let host: Host;
let where: Locations;
let initialized: Promise<void>;
/** Running calls by invocation id, so `plugin.cancel` stops the command a call started. */
const running = new Map<string, AbortController>();
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => {
  const id = `p:custom-tools-${++serial}`;
  // The host settles an effect itself within 120 s, so 130 s only guards a host that went silent.
  const answer = pending.add<PluginHostMethodMap[M]["result"]>(
    id,
    method,
    method === "host.effect.execute" ? 130000 : 10000,
  );
  try {
    send({ jsonrpc: "2.0", id, method, params } as never);
  } catch (error) {
    pending.drop(id);
    return Promise.reject(error);
  }
  return answer;
};
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "custom-tools-failed", message },
    });
};

/** The package setting; on unless switched off. */
async function enabled(occurrenceId: string): Promise<boolean> {
  const settings = await host.configuration(occurrenceId);
  return !(
    typeof settings === "object" &&
    settings !== null &&
    Reflect.get(settings, "enabled") === false
  );
}

async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke") return;
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    const occurrenceId = p.occurrenceId;
    if (!occurrenceId) throw new Error("Missing admitted occurrence");
    const on = await enabled(occurrenceId);
    const output =
      p.handler.id === LIST
        ? listTools(where, on)
        : p.handler.id === RUN
          ? await runCustom(where, on, p.input, (name, json) =>
              host.nested(occurrenceId, name, json, controller.signal),
            )
          : (() => {
              throw new Error("Unknown handler");
            })();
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
        effects: "unknown",
        reason: String(error).slice(0, 1024),
      },
    });
  } finally {
    running.delete(p.invocationId);
  }
}
const stop = () => process.exit(0);
let buffered: number[] = [];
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
        for (const controller of running.values()) controller.abort();
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        stop();
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        running.get(id)?.abort();
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if ("id" in frame) void handle(frame).catch(diagnostic);
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
process.stdin.on("end", stop);
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted custom-tools bootstrap identity/registry revision");
  // The plugin's own directory is its cwd; the workspace root is what the host names here.
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing plugin workspace location");
  where = { workspace, home: process.env["SYPI_PLUGIN_HOME"] ?? "" };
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
      requiredFeatures: ["contribution.registry.v1"],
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
  host = new Host(handshake.instance, request);
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
