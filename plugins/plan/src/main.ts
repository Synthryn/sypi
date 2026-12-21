import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostMethodMap,
  type PluginHostMethod,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { controllerInput, transformInput } from "@synthryn/sypi/sdk/hooks";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { PlanConsumer, type Request } from "./consumer.ts";
import { Autosaver } from "./autosave.ts";
import { declarations } from "./declarations.ts";
import { HOOKS, SETTLE, SUBMIT } from "./mode-declarations.ts";
import { PlanMode } from "./mode-runtime.ts";
import { Effects, ModeStore } from "./mode-store.ts";
import { MODE_VIEW, ModePanel } from "./mode-view.ts";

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
    const id = `p:plan-${++serial}`;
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
      params: { instanceId, severity: "error", code: "plan-failed", message },
    });
};
let consumer: PlanConsumer;
let planMode: PlanMode;
let initialized: Promise<void>;
let work = Promise.resolve();
const cancelled = new Set<string>();
type Invocation = Extract<PluginHostRequest, { method: "plugin.invoke" | "plugin.view.action" }>;
/** Hooks and the agent's tool run beside a waiting command: a command's own model turn calls the hooks. */
const runsAlone = (frame: PluginHostRequest) =>
  frame.method === "plugin.invoke" &&
  (frame.params.handler.id === SUBMIT || HOOKS.includes(frame.params.handler.id));
function answer(frame: Invocation, occurrenceId: string) {
  if (frame.method === "plugin.view.action")
    return frame.params.viewId === MODE_VIEW
      ? planMode.action(frame.params)
      : consumer.action(frame.params);
  const input = frame.params.input as { arguments?: { text?: unknown } } | null;
  const id = frame.params.handler.id;
  if (id === SUBMIT) return planMode.submit(occurrenceId, frame.params.scope, frame.params.input);
  if (id === SETTLE)
    return planMode.settle(
      occurrenceId,
      frame.params.scope.sessionId,
      controllerInput(frame.params.input).depth,
    );
  if (HOOKS.includes(id)) return planMode.hook(occurrenceId, transformInput(frame.params.input));
  const said = input?.arguments?.text;
  if (id === "review-command")
    return consumer.reviewCommand(occurrenceId, frame.params.scope, said);
  const [word = "", ...rest] = typeof said === "string" ? said.trim().split(/\s+/u) : [];
  if (word === "checklist")
    return consumer.command(
      occurrenceId,
      frame.params.scope,
      rest.length > 0 ? rest.join(" ") : undefined,
    );
  return planMode.command(occurrenceId, frame.params.scope, typeof said === "string" ? said : "");
}
async function handle(frame: PluginHostRequest) {
  await initialized;
  if (frame.method === "plugin.invoke" || frame.method === "plugin.view.action") {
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
      if (frame.method === "plugin.invoke")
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
      else
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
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
        features: [
          "host.supervision.v1",
          "host.effects.v1",
          "host.contributions.v1",
          "host.configuration.v1",
        ],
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
      } else if (frame.method === "plugin.cancel") {
        const id = frame.params.invocationId;
        cancelled.add(id);
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { instanceId: frame.params.instanceId, invocationId: id, status: "accepted" },
        });
      } else if ("id" in frame) {
        if (runsAlone(frame)) void handle(frame).catch(diagnostic);
        else work = work.then(() => handle(frame)).catch(diagnostic);
      }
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
    throw new Error("Missing trusted plan bootstrap identity/registry revision");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [
      "host.supervision.v1",
      "host.effects.v1",
      "host.contributions.v1",
      "host.configuration.v1",
    ],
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
      requiredInteractions: ["text", "group", "input", "button"],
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
  const view = described.results[1];
  const modeView = described.results[3];
  if (!view || !modeView) throw new Error("Missing plan view registration");
  consumer = new PlanConsumer(handshake.instance, tracker.request, view);
  const workspace = process.env["SYPI_PLUGIN_WORKSPACE"];
  if (!workspace) throw new Error("Missing plugin workspace location");
  const effects = new Effects(handshake.instance, tracker.request);
  planMode = new PlanMode(
    new ModeStore(effects),
    new ModePanel(effects, modeView),
    new Autosaver(effects, workspace),
  );
})();
void initialized.catch((error) => {
  diagnostic(error);
  process.exit(2);
});
