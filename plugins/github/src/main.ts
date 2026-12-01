import { createInterface } from "node:readline";
import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostEnvelope,
  type PluginHostInstance,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { GithubConsumer } from "./consumer.ts";
import { declarations } from "./declarations.ts";
import { GithubError } from "./http.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
] as const;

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
let instance: PluginHostInstance | undefined;
let consumer: GithubConsumer;
let contributionMode: ContributionMode | undefined;
const cancelled = new Set<string>();
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  const id = `p:github-${++serial}`;
  const { promise, resolve, reject } = Promise.withResolvers<PluginHostMethodMap[M]["result"]>();
  const timer = setTimeout(
    () => {
      pending.delete(id);
      reject(new Error(`${method}: deadline`));
    },
    method === "host.effect.execute" ? 120000 : 10000,
  );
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
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instance)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: {
        instanceId: instance.instanceId,
        severity: "error",
        code: "github-failed",
        message,
      },
    });
};

async function handle(
  frame: Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>,
) {
  await initialized;
  const p = frame.params;
  const reply = (result: Record<string, unknown>) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, invocationId: p.invocationId, ...result },
    } as PluginHostEnvelope);
  try {
    if (!p.occurrenceId) throw new GithubError("Missing admitted occurrence");
    if (cancelled.delete(p.invocationId)) throw new GithubError("Cancelled");
    const output =
      frame.method === "plugin.view.action"
        ? await consumer.action(frame.params)
        : await consumer.invoke(
            p.occurrenceId,
            p.scope,
            frame.params.handler.id,
            frame.params.input,
            frame.params.remainingMs,
          );
    reply({ status: "completed", output });
  } catch (error) {
    diagnostic(error);
    if (frame.method === "plugin.invoke")
      reply({
        status: "failed",
        effects: error instanceof GithubError ? error.effects : "none",
        reason: String(error).slice(0, 1024),
      });
    else reply({ status: "failed", output: null });
  }
}

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("Host frame overflow");
    const probeRaw: unknown = JSON.parse(line);
    const probeId =
      typeof probeRaw === "object" && probeRaw !== null ? Reflect.get(probeRaw, "id") : undefined;
    const probe = { id: typeof probeId === "string" ? probeId : undefined };
    const waiter = probe.id ? pending.get(probe.id) : undefined;
    const frame = decodePluginHostFrame(Buffer.from(`${line}\n`), {
      direction: "host-to-plugin",
      responseMethod: waiter?.method,
      protocol: { major: 1, minor: 1 },
      features: [...FEATURES],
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
        result: { instanceId: frame.params.instanceId, nonce: frame.params.nonce, status: "alive" },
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
    } else if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action") {
      // Concurrent: a write tool waits for the user's Post, which arrives as a view action.
      void handle(frame).catch(diagnostic);
    }
  } catch (error) {
    diagnostic(error);
    process.exit(2);
  }
});
lines.on("close", () => process.exit(0));

const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision) throw new Error("Missing trusted bootstrap identity/registry revision");
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing plugin workspace location");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instance = handshake.instance;
  await request("host.ready", { instanceId: instance.instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId: instance.instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: ["contribution.registry.v1", "contribution.portable.v1"],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "button"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  contributionMode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId: instance.instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
  const view = described.results.at(-1);
  if (!view) throw new Error("Missing github view registration");
  consumer = new GithubConsumer(handshake.instance, request, view, { workspace });
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
