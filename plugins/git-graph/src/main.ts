import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { Graph, Refusal } from "./consumer.ts";
import { COMMAND, declarations, TOOLS, VIEW } from "./declarations.ts";
import { Host, type Request } from "./host.ts";
import { View } from "./view.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.child-work.v1",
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
    const id = `p:git-graph-${++serial}`;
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
      params: { instanceId, severity: "error", code: "git-graph-failed", message },
    });
};
let graph: Graph;
let view: View;
let initialized: Promise<void>;
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

async function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return view.action(frame.params);
  const p = frame.params;
  if (p.handler.id === COMMAND)
    return view.command(
      occurrenceId,
      p.scope,
      (p.input as { arguments?: { text?: unknown } } | null)?.arguments?.text,
    );
  if (!(TOOLS as readonly string[]).includes(p.handler.id)) throw new Refusal("Unknown handler");
  const result = await graph.invoke(occurrenceId, p.scope, p.handler.id, p.input);
  await view.refresh(occurrenceId, p.scope);
  return result;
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
      const probeRaw: unknown = JSON.parse(Buffer.from(encoded).toString("utf8"));
      const probeId =
        typeof probeRaw === "object" && probeRaw !== null ? Reflect.get(probeRaw, "id") : undefined;
      const probe = { id: typeof probeId === "string" ? probeId : undefined };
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
      } else if (frame.method === "plugin.job.stop") {
        // Changes are registered as jobs the tray cannot stop; there is nothing to cancel.
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        // Reads finish in moments and changes are not cut short, so there is nothing to abort.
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
    throw new Error("Missing trusted task-runner bootstrap identity/registry revision");
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing plugin workspace location");
  const dataDirectory = process.env["SYPI_PLUGIN_DATA_DIR"];
  if (!dataDirectory) throw new Error("Missing plugin data folder location");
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
      requiredInteractions: ["text", "group", "button", "input", "choice"],
      optionalInteractions: ["badges", "code", "image", "diff"],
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
  const registration = described.results[declarations.length - 1];
  if (!registration) throw new Error(`Missing ${VIEW} view registration`);
  const drawn = (kind: "badges" | "code" | "image" | "diff") =>
    contributionMode?.interactions.includes(kind) === true;
  const host = new Host(handshake.instance, tracker.request);
  graph = new Graph(host, workspace, dataDirectory);
  view = new View(graph, registration, {
    badges: drawn("badges"),
    code: drawn("code"),
    image: drawn("image"),
    diff: drawn("diff"),
  });
  const owner = handshake.instance.instanceId;
  graph.attachHost((report) =>
    send({ jsonrpc: "2.0", method: "plugin.job.update", params: { instanceId: owner, ...report } }),
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
