import { readFileSync } from "node:fs";
import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionDescriptor, ContributionMode } from "sypi/sdk/contributions";
import { configuration } from "./config.ts";
import { runTool } from "./tools.ts";

const send = hostSender((line) => process.stdout.write(line));
const fail = (error: unknown) => {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  process.exit(2);
};

const manifest: { tools: ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;
let serial = 0;
let mode: ContributionMode | undefined;
let instanceId = "";
const pending = new Map<
  string,
  {
    method: PluginHostMethod;
    resolve(value: unknown): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
  }
>();
const cancelled = new Set<string>();
let work = Promise.resolve();
const request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> =>
  new Promise((resolve, reject) => {
    const id = `p:notebook-${++serial}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Host deadline"));
    }, 15000);
    pending.set(id, { method, resolve: (value) => resolve(value as never), reject, timer });
    try {
      send({ jsonrpc: "2.0", id, method, params } as PluginHostRequest);
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];

async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  const p = frame.params;
  try {
    await initialized;
    if (!workspace) throw new Error("Missing workspace location");
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("Cancelled or missing occurrence");
    const captured = await request("host.configuration.read", {
      instanceId,
      occurrenceId: p.occurrenceId,
      // Whether the code kernels package is installed decides what notebook.run tells the model.
      includeInstalledTools: true,
    });
    if (captured.configRevision !== p.scope.configRevision)
      throw new Error("Admitted configuration revision mismatch");
    const output = runTool(
      workspace,
      p.handler.id,
      p.input,
      configuration(captured.configuration),
      captured.installedTools,
    );
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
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
        // An edit may have reached the file before the error; only a refusal is known to have changed nothing.
        effects: "unknown",
        reason: (error instanceof Error ? error.message : String(error)).slice(0, 1024),
      },
    });
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on("data", (bytes: Buffer) => {
  try {
    buffer = Buffer.concat([buffer, bytes]);
    while (buffer.includes(10)) {
      const end = buffer.indexOf(10) + 1;
      if (end > 65536) throw new Error("Host frame overflow");
      const encoded = buffer.subarray(0, end);
      buffer = buffer.subarray(end);
      const probe: { id?: string } = JSON.parse(encoded.toString());
      const waiter = probe.id ? pending.get(probe.id) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        ...(waiter ? { responseMethod: waiter.method } : {}),
        protocol: { major: 1, minor: 1 },
        features: [...FEATURES],
        ...(mode ? { contributionMode: mode } : {}),
      });
      if (!("method" in frame)) {
        if (!waiter || !probe.id) throw new Error("Unsolicited response");
        clearTimeout(waiter.timer);
        pending.delete(probe.id);
        if ("error" in frame) waiter.reject(new Error(frame.error.message));
        else waiter.resolve(frame.result);
      } else if (frame.method === "plugin.ping")
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "alive" } });
      else if (frame.method === "plugin.cancel") {
        cancelled.add(frame.params.invocationId);
        send({ jsonrpc: "2.0", id: frame.id, result: { ...frame.params, status: "accepted" } });
      } else if (frame.method === "plugin.shutdown") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, status: "accepted" },
        });
        process.exit(0);
      } else if (frame.method === "plugin.invoke")
        work = work.then(() => invoke(frame)).catch(fail);
    }
    if (buffer.length > 65536) throw new Error("Host frame overflow");
  } catch (error) {
    fail(error);
  }
});
process.stdin.on("end", () => process.exit(0));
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
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: manifest.tools.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
})();
void initialized.catch(fail);
