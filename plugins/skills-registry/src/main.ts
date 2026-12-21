import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostJson,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { SkillsConsumer, type Request } from "./consumer.ts";
import { declarations, LIST_HOOK } from "./declarations.ts";
import { transformInput } from "@synthryn/sypi/sdk/hooks";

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
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:skills-${++serial}`;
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
  });
const tracker = trackEffects(request);
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "skills-registry-failed", message },
    });
};
let consumer: SkillsConsumer;
let initialized: Promise<void>;
const cancelled = new Set<string>();
/** The request hook never fails a request: anything unexpected leaves it unchanged. */
async function listHook(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  const p = frame.params;
  let output: PluginHostJson = { status: "unchanged" };
  try {
    await initialized;
    const input = transformInput(p.input);
    if (
      p.occurrenceId &&
      input.phase === "model.before_request" &&
      input.instructions.length < 128
    ) {
      const line = await consumer.skillsLine(p.occurrenceId, p.scope);
      if (line)
        output = { status: "replaced", value: { instructions: [...input.instructions, line] } };
    }
  } catch (error) {
    process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  } finally {
    tracker.finish(p.occurrenceId);
  }
  send({
    jsonrpc: "2.0",
    id: frame.id,
    result: { instanceId: p.instanceId, invocationId: p.invocationId, status: "completed", output },
  });
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.invoke" && frame.params.handler.id === LIST_HOOK)
    return listHook(frame);
  if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action") {
    const p = frame.params;
    try {
      if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
      if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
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
      if (frame.method === "plugin.invoke")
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
      else
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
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
      const waiter = probeId ? pending.get(probeId) : undefined;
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
        contributionMode,
      });
      if (!("method" in frame)) {
        if (!waiter || !probeId) throw new Error("Unsolicited host response");
        clearTimeout(waiter.timer);
        pending.delete(probeId);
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
        const id = frame.params.invocationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if ("id" in frame) {
        // Concurrent: a write tool waits for the user's Post, which arrives as a view action.
        void handle(frame).catch(diagnostic);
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
  if (!pkg || !revision) throw new Error("Missing trusted bootstrap identity/registry revision");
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
      requiredInteractions: ["text", "group", "button", "input"],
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
  if (!view) throw new Error("Missing skills view registration");
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  const stateDirectory = process.env["SYPI_PLUGIN_STATE_DIR"];
  if (!workspace || !stateDirectory) throw new Error("Missing plugin workspace or state location");
  consumer = new SkillsConsumer(handshake.instance, tracker.request, view, {
    workspace,
    stateDirectory,
  });
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
