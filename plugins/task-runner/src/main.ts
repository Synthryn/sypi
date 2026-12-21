import {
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
import { Consumer, type Request } from "./consumer.ts";
import { COMMAND, declarations, HOOK, OBSERVED, OBSERVER } from "./declarations.ts";
import { Refusal } from "./jobs.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.observation.v1",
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
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:task-runner-${++serial}`;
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
      params: { instanceId, severity: "error", code: "task-runner-failed", message },
    });
};
let consumer: Consumer;
let initialized: Promise<void>;
// Running calls by invocation id, so plugin.cancel can stop a task a call is waiting for.
const running = new Map<string, AbortController>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

function answer(frame: Invocation, occurrenceId: string, signal: AbortSignal) {
  if (frame.method === "plugin.view.action") return consumer.action(frame.params);
  const p = frame.params;
  if (p.handler.id === HOOK) return consumer.hook(occurrenceId, transformInput(p.input));
  if (p.handler.id === COMMAND)
    return consumer.command(
      occurrenceId,
      p.scope,
      (p.input as { arguments?: { text?: unknown } } | null)?.arguments?.text,
    );
  return consumer.invoke(occurrenceId, p.scope, p.handler.id, p.input, p.remainingMs, signal);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke" && frame.method !== "plugin.view.action") return;
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    if (!p.occurrenceId) throw new Refusal("Missing admitted occurrence");
    const output = await answer(frame, p.occurrenceId, controller.signal);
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
    running.delete(p.invocationId);
    tracker.finish(p.occurrenceId);
  }
}
// Observations the host cancelled before this process got to them.
const cancelled = new Set<string>();
async function observe(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  await initialized;
  const p = frame.params;
  const reply = (result: { status: "observed" } | { status: "failed"; reason: string }) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, observationId: p.observationId, ...result },
    });
  try {
    if (!p.occurrenceId) throw new Refusal("Missing admitted occurrence");
    if (!cancelled.delete(p.observationId)) await consumer.observe(p.occurrenceId, p.event);
    reply({ status: "observed" });
  } catch (error) {
    diagnostic(error);
    reply({ status: "failed", reason: String(error).slice(0, 1024) });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}
const stop = () => {
  consumer?.jobs.shutdown();
  process.exit(0);
};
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
        features: [...FEATURES],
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
        stop();
      } else if (frame.method === "plugin.job.stop") {
        consumer?.stopFromHost(frame.params.jobId);
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        running.get(id)?.abort();
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if (frame.method === "plugin.observe.cancel") {
        cancelled.add(frame.params.observationId);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            observationId: frame.params.observationId,
            status: "accepted",
          },
        });
      } else if (frame.method === "plugin.observe") void observe(frame).catch(diagnostic);
      else if ("id" in frame) void handle(frame).catch(diagnostic);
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
    throw new Error("Missing trusted task-runner bootstrap identity/registry revision");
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
  const view = described.results[declarations.length - 1];
  if (!view) throw new Error("Missing tasks view registration");
  consumer = new Consumer(handshake.instance, tracker.request, view, workspace);
  const owner = handshake.instance.instanceId;
  for (const phase of OBSERVED) {
    const index = declarations.findIndex((item) => item.contributionId === `${OBSERVER}-${phase}`);
    const observer = described.results[index];
    if (!observer) throw new Error(`Missing session observer registration ${phase}`);
    await request("host.events.subscribe", {
      instanceId: owner,
      registrationId: observer.registrationId,
      expectedRevision: observer.revision,
      remainingMs: 30000,
    });
  }
  consumer.attachHost((report) =>
    send({ jsonrpc: "2.0", method: "plugin.job.update", params: { instanceId: owner, ...report } }),
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
