import { mkdirSync } from "node:fs";
import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostInstance,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { runCheck } from "./check.ts";
import { declarationsFor, COMMAND } from "./declarations.ts";
import { Loop, USAGE } from "./engine.ts";
import { Host, type Request } from "./host.ts";
import { runMetric } from "./metric.ts";
import { Ratchet, TOOL } from "./ratchet.ts";
import { settingsOf } from "./settings.ts";
import { Store } from "./state.ts";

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
// Running commands by invocation id, so plugin.cancel (the person's interrupt) can stop the loop.
const running = new Map<string, AbortController>();
let serial = 0;
let instanceId: string | undefined;
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:loop-${++serial}`;
    const timer = setTimeout(
      () => {
        pending.delete(id);
        reject(new Error(`${method}: deadline`));
      },
      method === "host.effect.execute" ? 130000 : 10000,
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
      params: { instanceId, severity: "error", code: "loop-failed", message },
    });
};
let loop: Loop;
let ratchet: Ratchet;
let instance: PluginHostInstance | undefined;
let initialized: Promise<void>;
let contributionMode: ContributionMode | undefined;

/** The text typed after /loop; throws when it is not text. */
function argumentOf(input: unknown): string {
  const given =
    input !== null && typeof input === "object" && "arguments" in input ? input.arguments : null;
  const said = given !== null && typeof given === "object" && "text" in given ? given.text : "";
  if (typeof said !== "string" || said.length > 14_000) throw new Error(USAGE);
  return said;
}
async function handle(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  await initialized;
  const p = frame.params;
  const controller = new AbortController();
  running.set(p.invocationId, controller);
  try {
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (p.scope.profileId !== instance?.profileId) throw new Error("Profile mismatch");
    if (p.handler.id === TOOL) {
      const output = await ratchet.invoke(
        p.occurrenceId,
        p.scope.sessionId,
        p.input,
        controller.signal,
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
      return;
    }
    if (p.handler.id !== COMMAND) throw new Error("Unknown handler");
    const status = await loop.invoke(
      p.occurrenceId,
      p.scope,
      argumentOf(p.input),
      controller.signal,
    );
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output: { status: status.slice(0, 256) },
      },
    });
  } catch (error) {
    diagnostic(error);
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
  } finally {
    running.delete(p.invocationId);
    tracker.finish(p.occurrenceId);
  }
}
// The settings the package started with: the tool is declared only when they turn it on (applies at package start).
const offered = (() => {
  try {
    return settingsOf(JSON.parse(process.env["SYPI_PLUGIN_SETTINGS"] ?? "null")).ratchetEnabled;
  } catch {
    return false;
  }
})();
const stop = () => process.exit(0);
let buffered: number[] = [];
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
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        running.get(id)?.abort();
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if (frame.method === "plugin.invoke") void handle(frame).catch(diagnostic);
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
    throw new Error("Missing trusted loop bootstrap identity/registry revision");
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
  contributionMode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId,
    expectedRegistryRevision: revision,
    mutations: declarationsFor(offered).map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
  const dataDirectory = process.env["SYPI_PLUGIN_DATA_DIR"];
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!dataDirectory || !workspace) throw new Error("Missing plugin data folder or workspace");
  mkdirSync(dataDirectory, { recursive: true });
  instance = handshake.instance;
  loop = new Loop(
    new Host(handshake.instance, tracker.request),
    new Store(dataDirectory),
    runCheck,
    workspace,
  );
  ratchet = new Ratchet(new Host(handshake.instance, tracker.request), runMetric, workspace);
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
