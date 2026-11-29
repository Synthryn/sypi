import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { Consumer } from "./consumer.ts";
import { declarations, VIEW_AT } from "./declarations.ts";
import { Host, type Request } from "./host.ts";
import { Recorder } from "./recorder.ts";
import { Panel } from "./session.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.observation.v1",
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
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:prose-lint-${++serial}`;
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
      params: { instanceId, severity: "error", code: "prose-lint-failed", message },
    });
};
const recorder = new Recorder();
let consumer: Consumer;
let initialized: Promise<void>;
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return consumer.action(frame.params);
  const p = frame.params;
  return consumer.invoke(occurrenceId, p.scope, p.handler.id, p.input);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.observe") {
    const { event, occurrenceId, instanceId: id, observationId } = frame.params;
    try {
      if (
        event.context.kind === "operation" &&
        event.phase === "message.committed" &&
        event.message?.role === "assistant"
      )
        recorder.reply(event.context.scope.sessionId, event.message.text);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: id, observationId, status: "observed" },
      });
    } catch (error) {
      diagnostic(error);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: id,
          observationId,
          status: "failed",
          reason: String(error).slice(0, 1024),
        },
      });
    } finally {
      tracker.finish(occurrenceId);
    }
    return;
  }
  if (frame.method !== "plugin.invoke" && frame.method !== "plugin.view.action") return;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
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
const stop = () => process.exit(0);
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
      const probe = JSON.parse(Buffer.from(encoded).toString("utf8")) as { id?: string };
      const waiter = probe.id ? pending.get(probe.id) : undefined;
      const frame = decodePluginHostFrame(encoded, {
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
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if (frame.method === "plugin.observe.cancel")
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            observationId: frame.params.observationId,
            status: "accepted",
          },
        });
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
    throw new Error("Missing trusted prose-lint bootstrap identity/registry revision");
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
        "contribution.observers.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "button", "input", "choice"],
      optionalInteractions: ["badges", "table", "diff"],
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
  const view = described.results[VIEW_AT];
  const observer = described.results[VIEW_AT + 1];
  if (!view || !observer) throw new Error("Missing prose-lint registrations");
  await request("host.events.subscribe", {
    instanceId,
    registrationId: observer.registrationId,
    expectedRevision: observer.revision,
    remainingMs: 30000,
  });
  const host = new Host(handshake.instance, tracker.request);
  const drawn = (kind: "badges" | "table" | "diff") =>
    (contributionMode?.interactions ?? []).includes(kind);
  consumer = new Consumer(
    host,
    new Panel(
      host,
      view,
      workspace,
      {
        badges: drawn("badges"),
        table: drawn("table"),
        diff: drawn("diff"),
      },
      recorder,
    ),
    workspace,
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
