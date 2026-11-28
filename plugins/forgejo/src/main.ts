import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { Consumer } from "./consumer.ts";
import { declarations, PANEL, SETTLED, STATUS } from "./declarations.ts";
import { Host, type Request } from "./host.ts";
import { Publisher } from "./publish.ts";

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
) => {
  const id = `p:forgejo-${++serial}`;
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
    reject(error as Error);
  }
  return promise;
};
const tracker = trackEffects(request);
const diagnostic = (error: unknown) => {
  const message = String(error).slice(0, 1024);
  process.stderr.write(`${message}\n`);
  if (instanceId)
    send({
      jsonrpc: "2.0",
      method: "plugin.diagnostic",
      params: { instanceId, severity: "error", code: "forgejo-failed", message },
    });
};
let consumer: Consumer;
let initialized: Promise<void>;
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return consumer.action(frame.params);
  const p = frame.params;
  return consumer.invoke(occurrenceId, p.scope, p.handler.id, p.input, p.remainingMs);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.observe") {
    const p = frame.params;
    let result: { status: "observed" } | { status: "failed"; reason: string } = {
      status: "observed",
    };
    try {
      await consumer.observe(p);
    } catch (error) {
      diagnostic(error);
      result = { status: "failed", reason: String(error).slice(0, 1024) };
    }
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, observationId: p.observationId, ...result },
    });
    return;
  }
  if (frame.method !== "plugin.invoke" && frame.method !== "plugin.view.action") return;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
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
const cancelled = new Set<string>();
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
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if (frame.method === "plugin.observe.cancel") {
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            observationId: frame.params.observationId,
            status: "accepted",
          },
        });
      } else if (frame.method === "host.events.closed") {
        // The run.settled subscription is the only one; a closed one is not resubscribed.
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
process.stdin.on("end", stop);
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
initialized = (async () => {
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
      requiredInteractions: ["text", "group", "button"],
      optionalInteractions: ["badges", "table", "code", "diff", "choice"],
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
  const registration = (id: string) => {
    const found = described.results[declarations.findIndex((item) => item.contributionId === id)];
    if (!found) throw new Error(`Missing forgejo registration ${id}`);
    return found;
  };
  const drawn = (kind: "badges" | "table" | "code" | "diff" | "choice") =>
    contributionMode?.interactions.includes(kind) === true;
  const host = new Host(handshake.instance, tracker.request);
  consumer = new Consumer(
    host,
    new Publisher(
      host,
      { panel: registration(PANEL), status: registration(STATUS) },
      {
        badges: drawn("badges"),
        table: drawn("table"),
        code: drawn("code"),
        diff: drawn("diff"),
        choice: drawn("choice"),
      },
    ),
    { workspace },
  );
  const settled = registration(SETTLED);
  await request("host.events.subscribe", {
    instanceId,
    registrationId: settled.registrationId,
    expectedRevision: settled.revision,
    remainingMs: 30000,
  });
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
