// A scripted stand-in for an ACP agent, for tests: `node fake-agent.fixture.mjs '<config json>'`.
// Config: { authMethods, authLog, models, steps }. Each step of `steps` runs inside `session/prompt`:
//   { update }                          send a session/update notification
//   { ask: { name, method, params } }   send a request to the client and keep its answer under `name`
//   { untilCancelled: true }            wait for session/cancel
//   { stall: true }                     never answer, deaf to session/cancel
// The prompt ends with one text chunk `RESULTS {json}` holding what the agent saw, then its stop reason.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const config = JSON.parse(process.argv[2] ?? "{}");
const lines = createInterface({ input: process.stdin });
const waiting = new Map();
let nextId = 1;
const state = { cancelled: false };
let initialized;
let onCancel;

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `agent-${nextId++}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

lines.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === undefined) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  } else void handle(message);
});

async function handle(message) {
  const { id, method, params } = message;
  if (method === "initialize") {
    initialized = params;
    send({
      id,
      result: { protocolVersion: 1, agentCapabilities: {}, authMethods: config.authMethods ?? [] },
    });
  } else if (method === "authenticate") {
    // `authLog` names a file that records which sign-in method the client asked for.
    if (config.authLog !== undefined) appendFileSync(config.authLog, `${params.methodId}\n`);
    send({ id, result: {} });
  } else if (method === "session/new") {
    const models = config.models ?? [{ modelId: "gemini-test", name: "Gemini Test" }];
    if (config.configOptions !== undefined) {
      send({ id, result: { sessionId: "agent-session", configOptions: config.configOptions } });
      return;
    }
    send({
      id,
      result: {
        sessionId: "agent-session",
        models: { availableModels: models, currentModelId: models[0].modelId },
      },
    });
  } else if (method === "session/set_model") {
    // An agent with config options no longer has this method.
    send(
      config.configOptions === undefined
        ? { id, result: {} }
        : { id, error: { code: -32601, message: "method not found" } },
    );
  } else if (method === "session/set_config_option") {
    // Refuses anything but the offered option, so a wrong id cannot pass unnoticed.
    const known = config.configOptions?.some((option) => option.id === params.configId);
    send(known ? { id, result: {} } : { id, error: { code: -32602, message: "unknown option" } });
  } else if (method === "session/cancel") {
    state.cancelled = true;
    onCancel?.();
  } else if (method === "session/prompt") {
    state.cancelled = false;
    const sessionId = params.sessionId;
    const results = {};
    for (const step of config.steps ?? []) {
      if (state.cancelled) break;
      if (step.update !== undefined) {
        send({ method: "session/update", params: { sessionId, update: step.update } });
      } else if (step.ask !== undefined) {
        const answer = await ask(step.ask.method, { sessionId, ...step.ask.params });
        results[step.ask.name] = answer.error ?? answer.result;
      } else if (step.stall) {
        await new Promise(() => {});
      } else if (step.untilCancelled) {
        await new Promise((resolve) => {
          onCancel = resolve;
        });
      }
    }
    const report = { ...results, prompt: params.prompt, client: initialized };
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: `RESULTS ${JSON.stringify(report)}` },
        },
      },
    });
    send({ id, result: { stopReason: state.cancelled ? "cancelled" : "end_turn" } });
  }
}
