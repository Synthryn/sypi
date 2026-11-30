// A small channel package: the far end's JSON frames become channel frames and back, and two
// commands (`arm`, `fire`) show the runtime's wake. argv[2] is its JSON config:
// { declarations, mode, url, marker }.
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const config = JSON.parse(process.argv[2]);
const pkg = JSON.parse(process.env["SYPI_PLUGIN_PACKAGE"]);
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const pending = new Map();
let serial = 0;
let instanceId;
let view;

const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = `p:c-${++serial}`;
    pending.set(id, { resolve, reject });
    send({ jsonrpc: "2.0", id, method, params });
  });
const tell = (method, params) =>
  send({ jsonrpc: "2.0", method, params: { instanceId, channelId: "chat", ...params } });
const reply = (frame, result) => send({ jsonrpc: "2.0", id: frame.id, result });

/** Publishes the panel as the package's view: its text nodes are the given `[nodeId, text]` pairs. */
async function publish(occurrenceId, scope, lines) {
  const admitted = await request("host.effect.admit", {
    instanceId,
    occurrenceId,
    remainingMs: 10000,
    effect: {
      kind: "presentation.publish",
      registrationId: view.registration.registrationId,
      expectedRevision: view.registration.revision,
      delivery: {
        kind: "panel",
        view: {
          target: {
            identity: {
              runtimeId: scope.runtimeId,
              historyId: scope.historyId,
              sessionId: scope.sessionId,
            },
            operationId: scope.operationId,
          },
          execution: {
            profileId: scope.profileId,
            configRevision: scope.configRevision,
            generation: scope.generation,
            runId: scope.runId,
          },
          scope: {
            pluginId: pkg.id,
            pluginGeneration: scope.generation,
            viewId: view.descriptor.viewId,
            viewRevision: randomUUID(),
          },
          requiredInteractions: ["group", "text"],
          fallback: { kind: "text", text: "chat" },
          root: {
            ...view.descriptor.root,
            children: lines.map(([nodeId, text]) => ({ kind: "text", nodeId, text })),
          },
        },
      },
    },
  });
  await request("host.effect.execute", {
    instanceId,
    occurrenceId,
    actionId: admitted.actionId,
    actionRevision: admitted.actionRevision,
    remainingMs: 10000,
  });
}

async function invoke(frame) {
  const { handler, input, scope, occurrenceId } = frame.params;
  const text = input?.arguments?.text ?? "";
  if (handler.id === "arm") {
    // A wake in the near future, as the scheduler asks for one: a text node `wake:<ms>:<command>`.
    const at = Date.now() + Number(text);
    await publish(occurrenceId, scope, [[`wake:${at}:fire`, "go"]]);
  } else if (handler.id === "fire") {
    appendFileSync(config.marker, `fired:${text}\n`);
    await publish(occurrenceId, scope, [["result", `fired:${text}`]]);
  }
  reply(frame, {
    instanceId,
    invocationId: frame.params.invocationId,
    status: "completed",
    output: { handler: handler.id },
  });
}

/** What the far end says is a JSON frame; each kind becomes the channel frame it stands for. */
function fromFarEnd(data) {
  const frame = JSON.parse(data);
  if (frame.kind === "inbound")
    tell("plugin.channel.inbound", {
      sender: frame.sender,
      conversation: frame.conversation ?? "D1",
      text: frame.text,
    });
  else if (frame.kind === "answer")
    tell("plugin.channel.answer", {
      sender: frame.sender,
      conversation: frame.conversation ?? "D1",
      approvalId: frame.approvalId,
      nonce: frame.nonce,
      decision: frame.decision,
    });
}

const handle = async (frame) => {
  if (frame.id === "p:handshake") {
    if (frame.error) throw new Error(`handshake refused: ${frame.error.message}`);
    instanceId = frame.result.instance.instanceId;
    await request("host.ready", { instanceId, status: "ready" });
    const mode = config.mode;
    const negotiated = await request("host.contributions.negotiate", {
      instanceId,
      handshake: {
        protocols: [mode.protocol],
        requiredFeatures: mode.features,
        optionalFeatures: [],
        requiredInteractions: [],
        optionalInteractions: mode.interactions,
        limits: mode.limits,
      },
    });
    if (negotiated.negotiation.status !== "selected") throw new Error("negotiation refused");
    const described = await request("host.contributions.describe", {
      instanceId,
      expectedRegistryRevision: process.env["SYPI_PLUGIN_REGISTRY_REVISION"],
      mutations: config.declarations.map((descriptor) => ({ kind: "add", descriptor })),
    });
    if (described.status !== "described") throw new Error(described.reason);
    const index = config.declarations.findIndex((item) => item.kind === "view");
    view = { descriptor: config.declarations[index], registration: described.results[index] };
  } else if (!frame.method && pending.has(frame.id)) {
    const waiter = pending.get(frame.id);
    pending.delete(frame.id);
    if (frame.error) waiter.reject(new Error(frame.error.message));
    else waiter.resolve(frame.result);
  } else if (frame.method === "plugin.channel.wake")
    tell("plugin.channel.connect", { url: config.url });
  else if (frame.method === "plugin.channel.event") {
    if (frame.params.kind === "open") tell("plugin.channel.send", { data: '{"kind":"hello"}' });
    if (frame.params.kind === "message") fromFarEnd(frame.params.data);
  } else if (frame.method === "plugin.channel.reply")
    tell("plugin.channel.send", {
      data: JSON.stringify({
        kind: "reply",
        conversation: frame.params.conversation,
        text: frame.params.text,
      }),
    });
  else if (frame.method === "plugin.channel.approval") {
    const { conversation, approvalId, nonce, summary } = frame.params;
    tell("plugin.channel.send", {
      data: JSON.stringify({ kind: "offer", conversation, approvalId, nonce, summary }),
    });
  } else if (frame.method === "plugin.invoke") await invoke(frame);
  else if (frame.method === "plugin.ping")
    reply(frame, { instanceId, nonce: frame.params.nonce, status: "alive" });
  else if (frame.method === "plugin.shutdown") {
    reply(frame, { instanceId, status: "accepted" });
    process.exit(0);
  }
};

send({
  jsonrpc: "2.0",
  id: "p:handshake",
  method: "host.handshake",
  params: {
    protocols: [{ major: 1, minor: 1 }],
    applicationVersion: { major: 0, minor: 1, patch: 0 },
    package: pkg,
    requiredFeatures: ["host.supervision.v1", "host.effects.v1", "host.contributions.v1"],
    optionalFeatures: [],
    limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
  },
});
createInterface({ input: process.stdin }).on("line", (line) => {
  void handle(JSON.parse(line)).catch((error) => {
    process.stderr.write(`${error.stack}\n`);
    process.exit(2);
  });
});
