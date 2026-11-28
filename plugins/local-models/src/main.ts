import {
  decodePluginHostFrame,
  hostSender,
  trackEffects,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { Models } from "./api.ts";
import { Consumer } from "./consumer.ts";
import { COMMAND, declarations, HOOK } from "./declarations.ts";
import { Host, Refusal, type Request } from "./host.ts";
import { Jobs } from "./jobs.ts";
import { Publisher } from "./publish.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.child-work.v1",
] as const;
/** Time the host leaves a request beyond its own deadline before the plugin gives up waiting for the answer. */
const GRACE_MS = 10_000;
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
    const id = `p:local-models-${++serial}`;
    // A pull waits for the host's reply for as long as the host allows the request.
    const allowed = (params as { remainingMs?: number }).remainingMs ?? 110_000;
    const timer = setTimeout(
      () => {
        pending.delete(id);
        reject(new Error(`${method}: deadline`));
      },
      method === "host.effect.execute" ? allowed + GRACE_MS : GRACE_MS,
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
      params: { instanceId, severity: "error", code: "local-models-failed", message },
    });
};
let consumer: Consumer;
let initialized: Promise<void>;
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

async function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return consumer.action(frame.params);
  const p = frame.params;
  if (p.handler.id === COMMAND)
    return consumer.command(
      occurrenceId,
      p.scope,
      (p.input as { arguments?: { text?: unknown } } | null)?.arguments?.text,
    );
  if (p.handler.id === HOOK) {
    // The hook never refuses or fails a message: a status line that cannot be drawn stays as it was.
    try {
      await consumer.hook(occurrenceId, (p.input as unknown as PluginTransformInput).scope);
    } catch (error) {
      process.stderr.write(`local-models: hook: ${String(error).slice(0, 300)}\n`);
    }
    return { status: "unchanged" };
  }
  return consumer.invoke(occurrenceId, p.scope, p.handler.id, p.input, p.remainingMs);
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method !== "plugin.invoke" && frame.method !== "plugin.view.action") return;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Refusal("Missing admitted occurrence");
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
              effects: p.occurrenceId ? tracker.effects(p.occurrenceId) : "none",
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
    if (p.occurrenceId) tracker.finish(p.occurrenceId);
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
        process.exit(0);
      } else if (frame.method === "plugin.cancel")
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            instanceId: frame.params.instanceId,
            invocationId: frame.params.invocationId,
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
process.stdin.on("end", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision)
    throw new Error("Missing trusted local-models bootstrap identity/registry revision");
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
      requiredInteractions: ["text", "group", "button", "input", "choice"],
      optionalInteractions: ["badges", "table"],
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
  const statusView = described.results[declarations.length - 2];
  if (!view || !statusView) throw new Error("Missing local-models view registration");
  const host = new Host(handshake.instance, tracker.request);
  const drawn = (kind: "badges" | "table") =>
    contributionMode?.interactions.includes(kind) === true;
  const owner = handshake.instance.instanceId;
  consumer = new Consumer(
    new Models(host),
    new Publisher(host, view, statusView, {
      badges: drawn("badges"),
      table: drawn("table"),
      code: false,
    }),
    new Jobs(host, (report) =>
      send({
        jsonrpc: "2.0",
        method: "plugin.job.update",
        params: { instanceId: owner, ...report },
      }),
    ),
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
