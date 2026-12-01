import {
  decodePluginHostFrame,
  hostSender,
  toHostJson,
  trackEffects,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { ContributionMode } from "sypi/sdk/contributions";
import { controllerInput, transformInput } from "sypi/sdk/hooks";
import {
  BEFORE_REQUEST,
  CHECKPOINT,
  COMMAND,
  COMPLETE,
  declarations,
  OBSERVED,
  SETTLE,
} from "./declarations.ts";
import { Engine, USAGE } from "./engine.ts";
import { HostIo, NOTICE, VIEW, type Request } from "./io.ts";

const FEATURES = [
  "host.supervision.v1",
  "host.effects.v1",
  "host.contributions.v1",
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
let contributionMode: ContributionMode | undefined;
let engine: Engine;
let initialized: Promise<void>;
const send = hostSender((line) => process.stdout.write(line));
const request: Request = <M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) =>
  new Promise<PluginHostMethodMap[M]["result"]>((resolve, reject) => {
    const id = `p:goal-${++serial}`;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method}: deadline; not retried`));
    }, 10000);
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
};
const cancelled = new Set<string>();

async function invoke(frame: Extract<PluginHostRequest, { method: "plugin.invoke" }>) {
  await initialized;
  const p = frame.params;
  try {
    if (!p.occurrenceId || cancelled.delete(p.invocationId))
      throw new Error("Missing or cancelled admitted invocation");
    const id = p.handler.id;
    const output =
      id === COMMAND.id
        ? await engine.command(p.occurrenceId, p.scope, commandText(p.input))
        : id === CHECKPOINT.id || id === COMPLETE.id
          ? await engine.tool(id, p.occurrenceId, p.scope, p.input)
          : id === BEFORE_REQUEST.id
            ? await engine.instructions(p.occurrenceId, modelRequest(p.input))
            : id === SETTLE.id
              ? // Panels and saved state are addressed by the scope the host admitted this call under.
                await engine.settle(p.occurrenceId, {
                  ...controllerInput(p.input),
                  scope: p.scope,
                })
              : (() => {
                  throw new Error("Unknown goal handler");
                })();
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: {
        instanceId: p.instanceId,
        invocationId: p.invocationId,
        status: "completed",
        output: toHostJson(output),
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
    tracker.finish(p.occurrenceId);
  }
}

function modelRequest(value: unknown) {
  const input = transformInput(value);
  if (input.phase !== "model.before_request") throw new Error("Unexpected goal hook phase");
  return input;
}

function commandText(input: unknown): string {
  const text = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
  if (text === undefined || text === null) return "";
  if (typeof text !== "string" || text.length > 4200) throw new Error(`Use ${USAGE}`);
  return text;
}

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
    if (!p.occurrenceId) throw new Error("Missing admitted occurrence");
    if (!cancelled.delete(p.observationId)) await engine.observe(p.occurrenceId, p.event);
    reply({ status: "observed" });
  } catch (error) {
    diagnostic(error);
    reply({ status: "failed", reason: String(error).slice(0, 1024) });
  } finally {
    tracker.finish(p.occurrenceId);
  }
}

let buffered: number[] = [];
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
      } else if (frame.method === "plugin.invoke") void invoke(frame).catch(diagnostic);
      else if (frame.method === "plugin.observe") void observe(frame).catch(diagnostic);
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
  if (!pkg || !revision)
    throw new Error("Missing trusted goal bootstrap identity/registry revision");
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
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error(described.reason);
  const registration = (id: string) => {
    const found = described.results[declarations.findIndex((item) => item.contributionId === id)];
    if (!found) throw new Error(`Missing goal registration ${id}`);
    return found;
  };
  engine = new Engine(
    new HostIo(handshake.instance, tracker.request, {
      view: registration(VIEW),
      notice: registration(NOTICE),
    }),
    Date.now,
    diagnostic,
  );
  for (const phase of OBSERVED) {
    const observer = registration(`goal-observe-${phase}`);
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
