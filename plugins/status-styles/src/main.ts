import {
  decodePluginHostFrame,
  hostSender,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
} from "sypi/sdk/host";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import type { ContributionMode } from "sypi/sdk/contributions";
import { SEGMENTS } from "./config.ts";
import { COMMANDS, declarations, HOOK, segmentContribution } from "./declarations.ts";
import { Focus } from "./focus.ts";
import { Host, type Request } from "./host.ts";
import { realProbes } from "./probes.ts";
import { Publisher } from "./publish.ts";
import { Enabled } from "./state.ts";
import { Styles } from "./styles.ts";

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
    const id = `p:status-styles-${++serial}`;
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
      params: {
        instanceId,
        severity: "error",
        code: "status-styles-failed",
        message,
      },
    });
};
let styles: Styles;
let initialized: Promise<void>;
let work = Promise.resolve();
const cancelled = new Set<string>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;
const isHook = (frame: PluginHostRequest) =>
  frame.method === "plugin.invoke" && frame.params.handler.id === HOOK;

function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action") return styles.action(frame.params);
  const id = frame.params.handler.id;
  if (id === HOOK)
    return styles.hook(occurrenceId, frame.params.input as unknown as PluginTransformInput);
  const said = (frame.params.input as { arguments?: { text?: unknown } } | null)?.arguments?.text;
  if (said !== undefined && said !== null && (typeof said !== "string" || said.length > 64))
    throw new Error("Arguments too long");
  const text = typeof said === "string" ? said : "";
  if (id === COMMANDS.style) return styles.command(occurrenceId, frame.params.scope, text);
  if (id === COMMANDS.focus) return styles.focusCommand(occurrenceId, frame.params.scope, text);
  throw new Error("Unknown handler");
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.observe") {
    const p = frame.params;
    try {
      if (!cancelled.delete(p.observationId)) await styles.observe(p);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          observationId: p.observationId,
          status: "observed",
        },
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
      const probe = JSON.parse(Buffer.from(encoded).toString("utf8")) as {
        id?: string;
      };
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
      } else if (frame.method === "plugin.cancel" || frame.method === "plugin.observe.cancel") {
        const id =
          frame.method === "plugin.cancel" ? frame.params.invocationId : frame.params.observationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result:
            frame.method === "plugin.cancel"
              ? {
                  instanceId: frame.params.instanceId,
                  invocationId: id,
                  status: "accepted",
                }
              : {
                  instanceId: frame.params.instanceId,
                  observationId: id,
                  status: "accepted",
                },
        });
      } else if (frame.method === "host.events.closed") {
        // The usage observer is the only subscription; a closed one is not resubscribed.
      } else if ("id" in frame) {
        // Hooks and observers run beside a waiting command: the agent's own requests call them.
        if (isHook(frame) || frame.method === "plugin.observe")
          void handle(frame).catch(diagnostic);
        else work = work.then(() => handle(frame)).catch(diagnostic);
      }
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
    throw new Error("Missing trusted status-styles bootstrap identity/registry revision");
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
    limits: {
      frameBytes: 65536,
      nesting: 16,
      identifierBytes: 256,
      collectionEntries: 128,
    },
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
        "contribution.hooks.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["text", "group", "button"],
      optionalInteractions: ["badges"],
      limits: {
        frameBytes: 65536,
        nesting: 16,
        collectionEntries: 128,
        queueEvents: 32,
      },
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
    if (!found) throw new Error(`Missing status-styles registration ${id}`);
    return found;
  };
  const host = new Host(handshake.instance, tracker.request);
  styles = new Styles(
    host,
    new Publisher(host, {
      panel: registration("status-styles-view"),
      segments: Object.fromEntries(
        SEGMENTS.map((id) => [id, registration(segmentContribution(id))]),
      ) as never,
    }),
    realProbes(workspace),
    new Focus(),
    new Enabled(dataDirectory),
    workspace,
  );
  const usage = registration("status-styles-model-usage");
  await request("host.events.subscribe", {
    instanceId,
    registrationId: usage.registrationId,
    expectedRevision: usage.revision,
    remainingMs: 30000,
  });
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
