import { createInterface } from "node:readline";
import {
  hostSender,
  decodePluginHostFrame,
  trackEffects,
  type PluginHostEnvelope,
  type PluginHostInstance,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  hostFrameId,
} from "@synthryn/sypi/sdk/host";
import { transformInput } from "@synthryn/sypi/sdk/hooks";
import type { ContributionMode } from "@synthryn/sypi/sdk/contributions";
import { HOOKS, VIEW, declarations } from "./declarations.ts";
import { handle } from "./hooks.ts";
import { Dictation } from "./dictation.ts";
import { Host } from "./host.ts";
import { Panel } from "./panel.ts";
import { Recorder } from "./recorder.ts";
import { Speaker } from "./speaker.ts";
import { CHANNEL, SENDER } from "./talk.ts";
import { Voice } from "./voice.ts";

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
let instance: PluginHostInstance;
let mode: ContributionMode | undefined;
let voice: Voice;
const speaker = new Speaker();
const dictation = new Dictation();
const send = hostSender((line) => process.stdout.write(line));
function request<M extends PluginHostMethod>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
): Promise<PluginHostMethodMap[M]["result"]> {
  const id = `p:voice-${++serial}`;
  const { promise, resolve, reject } = Promise.withResolvers<PluginHostMethodMap[M]["result"]>();
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`${method}: deadline`));
  }, 30000);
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
  return promise;
}
const tracker = trackEffects(request);

async function work(
  frame: Extract<
    PluginHostRequest,
    { method: "plugin.invoke" | "plugin.view.action" | "plugin.observe" }
  >,
) {
  await initialized;
  const p = frame.params;
  if (frame.method === "plugin.observe") {
    try {
      await voice.observe(frame.params);
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          observationId: frame.params.observationId,
          status: "observed",
        },
      });
    } catch (error) {
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: p.instanceId,
          observationId: frame.params.observationId,
          status: "failed",
          reason: String(error).slice(0, 1024),
        },
      });
    } finally {
      tracker.finish(frame.params.occurrenceId);
    }
    return;
  }
  const reply = (result: Record<string, unknown>) =>
    send({
      jsonrpc: "2.0",
      id: frame.id,
      result: { instanceId: p.instanceId, invocationId: frame.params.invocationId, ...result },
    } as PluginHostEnvelope);
  try {
    if (!frame.params.occurrenceId) throw new Error("Missing admitted occurrence");
    const call = { occurrenceId: frame.params.occurrenceId, scope: frame.params.scope };
    if (frame.method === "plugin.view.action") {
      reply({ status: "completed", output: await voice.action(frame.params) });
      return;
    }
    const id = frame.params.handler.id;
    const output = HOOKS.includes(id)
      ? await handle(
          {
            record: (sessionId, messages) => voice.recorder.messages(sessionId, messages),
            instruction: async (occurrenceId, input) => {
              const { config, auto } = await voice.control(occurrenceId, input.scope);
              return auto.replies && config.speakMode === "off"
                ? config.replyInstruction
                : undefined;
            },
          },
          call.occurrenceId,
          transformInput(frame.params.input),
        )
      : id === "voice.speak"
        ? await voice.tool(frame.params.input, call)
        : await voice.command(id, frame.params.input, call);
    reply({ status: "completed", output });
  } catch (error) {
    if (frame.method === "plugin.view.action") reply({ status: "failed", output: null });
    else
      reply({
        status: "failed",
        effects: tracker.effects(frame.params.occurrenceId ?? ""),
        reason: String(error).slice(0, 1024),
      });
  } finally {
    tracker.finish(frame.params.occurrenceId ?? "");
  }
}

function quit(code: number): never {
  speaker.dispose();
  dictation.dispose();
  process.exit(code);
}
// Speech processes are this process's children; whatever ends it ends them.
process.on("exit", () => {
  speaker.dispose();
  dictation.dispose();
});
process.on("SIGTERM", () => quit(0));
process.on("SIGINT", () => quit(0));

const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  try {
    if (Buffer.byteLength(line) > 65536) throw new Error("Host frame overflow");
    const probeId = hostFrameId(line);
    const waiter = probeId ? pending.get(probeId) : undefined;
    const frame = decodePluginHostFrame(Buffer.from(`${line}\n`), {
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
    } else if (
      frame.method === "plugin.invoke" ||
      frame.method === "plugin.view.action" ||
      frame.method === "plugin.observe"
    )
      void work(frame).catch(fatal);
    else if (frame.method === "plugin.channel.reply")
      voice?.channelReply(frame.params.conversation, frame.params.text);
    else if (frame.method === "plugin.ping")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, nonce: frame.params.nonce, status: "alive" },
      });
    else if (frame.method === "plugin.cancel")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          invocationId: frame.params.invocationId,
          status: "accepted",
        },
      });
    else if (frame.method === "plugin.observe.cancel")
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: {
          instanceId: frame.params.instanceId,
          observationId: frame.params.observationId,
          status: "accepted",
        },
      });
    else if (frame.method === "plugin.shutdown") {
      send({
        jsonrpc: "2.0",
        id: frame.id,
        result: { instanceId: frame.params.instanceId, status: "accepted" },
      });
      quit(0);
    }
  } catch (error) {
    fatal(error);
  }
});
lines.on("close", () => quit(0));
function fatal(error: unknown): never {
  process.stderr.write(`${String(error).slice(0, 1024)}\n`);
  return quit(2);
}

const initialized = (async () => {
  const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"] ?? "null");
  const revision = process.env["SYPI_PLUGIN_REGISTRY_REVISION"];
  if (!pkg || !revision) throw new Error("Missing trusted bootstrap identity");
  const handshake = await request("host.handshake", {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: [...FEATURES],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  });
  instance = handshake.instance;
  await request("host.ready", { instanceId: instance.instanceId, status: "ready" });
  const negotiated = await request("host.contributions.negotiate", {
    instanceId: instance.instanceId,
    handshake: {
      protocols: [{ major: 1, minor: 1 }],
      requiredFeatures: [
        "contribution.registry.v1",
        "contribution.portable.v1",
        "contribution.hooks.v1",
        "contribution.observers.v1",
      ],
      optionalFeatures: [],
      requiredInteractions: ["group", "text", "button"],
      optionalInteractions: [],
      limits: { frameBytes: 65536, nesting: 16, collectionEntries: 128, queueEvents: 32 },
    },
  });
  if (negotiated.negotiation.status !== "selected") throw new Error(negotiated.negotiation.reason);
  mode = negotiated.negotiation.mode;
  const described = await request("host.contributions.describe", {
    instanceId: instance.instanceId,
    expectedRegistryRevision: revision,
    mutations: declarations.map((descriptor) => ({ kind: "add", descriptor })),
  });
  if (described.status !== "described") throw new Error("Contribution registration refused");
  const view = described.results[VIEW];
  if (!view) throw new Error("Contribution registration refused");
  const host = new Host(instance, tracker.request);
  voice = new Voice(
    host,
    new Panel(host, view),
    new Recorder(),
    speaker,
    dictation,
    (conversation, text) =>
      send({
        jsonrpc: "2.0",
        method: "plugin.channel.inbound",
        params: {
          instanceId: instance.instanceId,
          channelId: CHANNEL,
          sender: SENDER,
          conversation,
          text,
        },
      }),
  );
  for (const registration of described.results.slice(VIEW + 3))
    await request("host.events.subscribe", {
      instanceId: instance.instanceId,
      registrationId: registration.registrationId,
      expectedRevision: registration.revision,
      remainingMs: 30000,
    });
})();
void initialized.catch(fatal);
