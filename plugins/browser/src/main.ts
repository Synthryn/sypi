import {
  hostSender,
  decodePluginHostFrame,
  type PluginHostMethod,
  type PluginHostRequest,
  type PluginHostMethodMap,
  isPluginHostPackage,
  hostFrameId,
  trackEffects,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import {
  BrowserConsumer,
  BrowserError,
  BrowserSession,
  configuration,
  type Request,
} from "./consumer.ts";
import { COMMAND, declarations, SETTLED, STATUS } from "./declarations.ts";
import { Relay, filePin, memoryPin, pairedHash } from "./relay.ts";
import { RelayLink } from "./relay-link.ts";
import { StatusLine, statusText } from "./status.ts";
const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
  "host.configuration.v1",
  "host.observation.v1",
] as const;
const session = new BrowserSession(30000);
const stateDir = process.env["SYPI_PLUGIN_STATE_DIR"];
const link = new RelayLink(
  new Relay(
    () => (stateDir ? pairedHash(stateDir) : undefined),
    stateDir ? filePin(stateDir) : memoryPin(),
  ),
);
let statusLine: StatusLine | undefined;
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
const tracker = trackEffects(request);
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
    const consumer = new BrowserConsumer(
      p.instanceId,
      request,
      config,
      session,
      process.env["SYPI_PLUGIN_WORKSPACE"],
      undefined,
      { link, stateDir },
    );
    const occurrenceId = p.occurrenceId;
    const show = () =>
      statusLine?.show(occurrenceId, p.scope, statusText(config.chromeRelay, link, session));
    const output =
      p.handler.id === COMMAND
        ? await consumer.command(commandText(p.input))
        : await consumer.invoke(p.occurrenceId, p.handler.id, p.input);
    await show()?.catch(() => undefined);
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
function commandText(input: unknown): string {
  const text = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
  if (text === undefined || text === null) return "";
  if (typeof text !== "string" || text.length > 64)
    throw new BrowserError("Use /browser [visible|headless|pair]", "none");
  return text;
}
/** A turn ended: suspend the tabs when the person asked for it. */
async function settled(frame: Extract<PluginHostRequest, { method: "plugin.observe" }>) {
  await initialized;
  const p = frame.params;
  const reply = (result: { status: "observed" } | { status: "failed"; reason: string }) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, observationId: p.observationId, ...result },
    });
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (!cancelled.delete(p.observationId)) {
      const captured = await tracker.request("host.configuration.read", {
        instanceId: p.instanceId,
        occurrenceId: p.occurrenceId,
      });
      if (configuration(captured.configuration).freezeOnTurnEnd) await session.freeze();
    }
    reply({ status: "observed" });
  } catch (error) {
    reply({ status: "failed", reason: String(error).slice(0, 1024) });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}
// The engine must never outlive the plugin process.
const exit = (code: number) =>
  void Promise.all([session.close(), link.relay.close()]).finally(() => process.exit(code));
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
      const probeId = hostFrameId(encoded);
      const waiter = probeId ? pending.get(probeId) : undefined;
      const frame = decodePluginHostFrame(encoded, {
        direction: "host-to-plugin",
        responseMethod: waiter?.method,
        protocol: { major: 1, minor: 1 },
        features: [...FEATURES],
        contributionMode: mode,
      });
      if (!("method" in frame)) {
        if (!waiter || !probeId) throw new Error("Unsolicited response");
        clearTimeout(waiter.timer);
        pending.delete(probeId);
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
      } else if (frame.method === "plugin.observe") void settled(frame).catch(fail);
      else if ("id" in frame) work = work.then(() => invoke(frame)).catch(fail);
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
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  const instanceId = handshake.instance.instanceId;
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
  const observer =
    described.results[declarations.findIndex((item) => item.contributionId === SETTLED)];
  if (!observer) throw new Error("Missing browser observer registration");
  const status =
    described.results[declarations.findIndex((item) => item.contributionId === STATUS)];
  if (!status) throw new Error("Missing Chrome relay status registration");
  statusLine = new StatusLine(request, instanceId, status, {
    id: pkg.id,
    generation: handshake.instance.generation,
  });
  await request("host.events.subscribe", {
    instanceId,
    registrationId: observer.registrationId,
    expectedRevision: observer.revision,
    remainingMs: 30000,
  });
})();
void initialized.catch(fail);
