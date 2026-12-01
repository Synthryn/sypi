import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostMethodMap,
  isPluginHostPackage,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import {
  BrowserConsumer,
  BrowserError,
  BrowserSession,
  configuration,
  type Request,
} from "./consumer.ts";
import { declarations } from "./declarations.ts";
const session = new BrowserSession(30000);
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
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    // ES2022 does not expose Promise.withResolvers.
    const id = `p:browser-${++serial}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Host deadline; not retried"));
    }, 15000);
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
const cancelled = new Set<string>();
let work = Promise.resolve();
async function invoke(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke") throw new Error("Unsupported invocation");
  const p = frame.params;
  try {
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("Missing or cancelled occurrence");
    const captured = await request("host.configuration.read", {
      instanceId: p.instanceId,
      occurrenceId: p.occurrenceId,
    });
    if (captured.configRevision !== p.scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const config = configuration(captured.configuration);
    session.timeoutMs = config.navigationTimeoutMs;
    const consumer = new BrowserConsumer(
      p.instanceId,
      request,
      config,
      session,
      process.env["SYPI_PLUGIN_WORKSPACE"],
    );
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
        effects: error instanceof BrowserError ? error.effects : "none",
        reason: String(error).slice(0, 1024),
      },
    });
  }
}
// The engine must never outlive the plugin process.
const exit = (code: number) => void session.close().finally(() => process.exit(code));
const fail = (error: unknown) => {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  exit(2);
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
      const probeRaw: unknown = JSON.parse(Buffer.from(encoded).toString("utf8"));
      const probeId =
        typeof probeRaw === "object" && probeRaw !== null ? Reflect.get(probeRaw, "id") : undefined;
      const probe = { id: typeof probeId === "string" ? probeId : undefined };
      const waiter = probe.id ? pending.get(probe.id) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: waiter?.method,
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
        if (!waiter || !probe.id) throw new Error("Unsolicited response");
        clearTimeout(waiter.timer);
        pending.delete(probe.id);
        if ("error" in frame) waiter.reject(new Error(frame.error.message));
        else waiter.resolve(frame.result);
      } else if (frame.method === "plugin.ping")
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "alive" } });
      else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        exit(0);
      } else if (frame.method === "plugin.cancel") {
        cancelled.add(frame.params.invocationId);
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "accepted" } });
      } else if ("id" in frame) work = work.then(() => invoke(frame)).catch(fail);
    }
  } catch (error) {
    fail(error);
  }
});
process.stdin.on("end", () => exit(0));
process.on("SIGTERM", () => exit(0));
process.on("SIGINT", () => exit(0));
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
