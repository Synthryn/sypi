import { basename } from "node:path";
import {
  decodePluginHostFrame,
  hostSender,
  trackEffects,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import {
  COMMAND,
  declarations,
  observerId,
  PHASES,
  QUOTA_CONTRIBUTION,
  VIEW_CONTRIBUTION,
} from "./declarations.ts";
import { Host, type Request } from "./host.ts";
import { Recorder } from "./observe.ts";
import { Store } from "./store.ts";
import { Quota } from "./quota.ts";
import { View } from "./view.ts";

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
    const id = `p:usage-insights-${++serial}`;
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
      params: { instanceId, severity: "error", code: "usage-insights-failed", message },
    });
};
let host: Host;
let view: View;
let quota: Quota;
let recorder: Recorder;
let initialized: Promise<void>;
/** Commands and panel presses run one at a time; observations keep their own order. */
let work = Promise.resolve();
let observing = Promise.resolve();
const cancelled = new Set<string>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;

function answer(frame: Invocation) {
  if (frame.method === "plugin.view.action") return view.action(frame.params);
  if (frame.params.handler.id !== COMMAND) throw new Error("Unknown handler");
  const { input } = frame.params;
  const given =
    typeof input === "object" && input !== null && "arguments" in input ? input["arguments"] : null;
  const said =
    typeof given === "object" && given !== null && "text" in given ? given["text"] : undefined;
  return view.command(frame.params.occurrenceId as string, frame.params.scope, said);
}

async function observe(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  await initialized;
  const p = frame.params;
  try {
    const { event } = p;
    if (!cancelled.delete(p.observationId) && event.context.kind === "operation") {
      const { scope } = event.context;
      const config = await host.settings(p.occurrenceId, scope);
      // The quota is a convenience: a refused publication never fails the ledger's observation.
      if (recorder.record(event, config))
        await quota.show(p.occurrenceId, scope, config).catch(() => undefined);
    }
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, observationId: p.observationId, status: "observed" },
    });
  } catch (error) {
    diagnostic(error);
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        observationId: p.observationId,
        status: "failed",
        reason: String(error).slice(0, 1024),
      },
    });
  }
}

async function handle(frame: Invocation) {
  await initialized;
  const p = frame.params;
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (cancelled.delete(p.invocationId)) throw new Error("Cancelled");
    const output = await answer(frame);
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
        process.exit(0);
      } else if (frame.method === "plugin.cancel" || frame.method === "plugin.observe.cancel") {
        const id =
          frame.method === "plugin.cancel" ? frame.params.invocationId : frame.params.observationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result:
            frame.method === "plugin.cancel"
              ? { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" }
              : { instanceId: frame.params.instanceId, observationId: id, status: "accepted" },
        });
      } else if (frame.method === "host.events.closed") {
        // The observers are the only subscriptions; a closed one is not resubscribed.
      } else if (frame.method === "plugin.observe")
        observing = observing.then(() => observe(frame));
      else if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action")
        work = work.then(() => handle(frame)).catch(diagnostic);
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
    throw new Error("Missing trusted usage-insights bootstrap identity/registry revision");
  const dataDirectory = process.env["SYPI_PLUGIN_DATA_DIR"];
  if (!dataDirectory) throw new Error("Missing data folder location");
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
      requiredInteractions: ["text", "group", "button", "choice"],
      optionalInteractions: ["badges", "image"],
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
    if (!found) throw new Error(`Missing usage-insights registration ${id}`);
    return found;
  };
  host = new Host(handshake.instance, tracker.request);
  const store = new Store(dataDirectory);
  recorder = new Recorder(store, basename(workspace).slice(0, 64) || "workspace");
  const drawn = (kind: "badges" | "image") =>
    contributionMode?.interactions.includes(kind) === true;
  view = new View(host, registration(VIEW_CONTRIBUTION), store, workspace, dataDirectory, {
    badges: drawn("badges"),
    image: drawn("image"),
  });
  quota = new Quota(host, registration(QUOTA_CONTRIBUTION), store, drawn("badges"));
  for (const phase of PHASES) {
    const observer = registration(observerId(phase));
    await request("host.events.subscribe", {
      instanceId,
      registrationId: observer.registrationId,
      expectedRevision: observer.revision,
      remainingMs: 30000,
    });
  }
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
