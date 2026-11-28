// Local models end to end: the guided "Connect an HTTP API" form typed in the client (destinations
// for a local server), model calls (the installed models, what is loaded, details of one model whose
// answer the host cuts at its size cap, a pull as a Jobs tray job, a removal), the status line segment
// and the /models-local panel (the table, a picked model, the Pull button, /models-local pull and remove handing over to their tools).
// fake-ollama.mjs logs every request it received to local-models-requests.log.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const TOKEN = "local_models_qualify_token";

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
// The setup form names the server's address, so its port is chosen when this module loads.
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const call = (tool, args) => ({ tool, args });
export const scripts = {
  "list the local models": call("localmodels.list", {}),
  "which model is loaded": call("localmodels.list", { running: true }),
  "details of llama": call("localmodels.list", { model: "llama3.2:3b" }),
  "details of qwen": call("localmodels.list", { model: "qwen2.5-coder:7b" }),
  "pull the tiny model": call("localmodels.pull", { model: "tinyllama:1b" }),
  "remove the tiny model": call("localmodels.remove", { model: "tinyllama:1b" }),
};

export async function localModels({ run, out, model, log }) {
  const requests = join(out, "local-models-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-ollama.mjs",
    { QUALIFY_LM_PORT: String(PORT), QUALIFY_LM_LOG: requests },
    "fake ollama up",
  );
  try {
    await scenario({ run, out, model, log, requests });
  } finally {
    fake.stop();
  }
}

/** The newest /models-local panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "local-models",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

/** The newest status line text the package published. */
async function status({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) =>
      delivery.kind === "panel" && delivery.view.scope.viewId === "local-models-status",
  );
  return views.at(-1)?.delivery.view.root.text;
}

async function scenario({ run, out, model, log, requests }) {
  const shot = (name, options = {}) => {
    appendFileSync(requests, `-- capture ${name}\n`);
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 60,
        cellsOnly: true,
        timeout: 25,
        ...options,
      }),
    );
  };
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "local-models");
  log("plugin installed");
  const { peer, profileId } = client;
  // The guided form, typed as a person would: address, name, a token (the fake server ignores it), then Connect.
  shot("local-models-1-setup.png", {
    keys: [
      "\x10",
      "Connect an HTTP API",
      "\r",
      BASE,
      "\t",
      "ollama",
      "\t",
      TOKEN,
      "\t",
      "\t",
      "\r",
    ],
    settle: 2.5,
    timeout: 90,
  });
  // The server's port is not Ollama's usual one: say where it is, keeping the destinations the form wrote.
  const written = (await peer.getPluginSettings(profileId)).find(
    (entry) => entry.packageId === "local-models",
  );
  check("the guided setup wrote five destinations", written?.value?.destinations?.length === 5);
  await peer.openProfileEditor(profileId);
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-local-models",
        packageId: "local-models",
        value: { ...written?.value, ollamaUrl: BASE, openaiUrl: `${BASE}v1/` },
      },
    ],
    peer.getProfileEditorState(profileId)?.guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  await sleep(1500);

  for (const prompt of [
    "list the local models",
    "which model is loaded",
    "details of llama",
    "details of qwen",
    "pull the tiny model",
    "remove the tiny model",
  ])
    await sendMessage(client, prompt);
  shot("local-models-2-transcript.png", { rows: 90 });
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "the list has size, family, quantization and context for each model, and the other server's",
    results.some(
      (r) =>
        r.type === "models" &&
        r.rows?.some((row) =>
          row.join("|").startsWith("qwen2.5-coder:7b|4.7 GB|qwen2|7.6B|Q4_K_M|32K|"),
        ) &&
        r.rows?.some((row) => row[0] === "gemma-2-9b-it" && row[7] === "OpenAI-compatible"),
    ),
  );
  check(
    "the loaded model is named with its memory",
    results.some(
      (r) =>
        r.type === "running" &&
        r.rows?.[0]?.[0] === "qwen2.5-coder:7b" &&
        r.rows[0][1] === "6.1 GB",
    ),
  );
  check(
    "details whose answer the host cut at its size cap say so; a short name finds the model",
    results.some((r) => r.type === "model" && r.text?.includes("cut at the host's size cap")) &&
      results.some((r) => r.type === "model" && r.text?.includes("Context length: 32K tokens")),
  );
  check(
    "the pull succeeded and the removal after it",
    results.some((r) => r.type === "pull" && r.status === "ok") &&
      results.some((r) => r.type === "remove" && r.status === "ok"),
  );
  log(
    `pull/remove: ${JSON.stringify(results.filter((r) => r.type === "pull" || r.type === "remove" || r.status !== "ok"))}`,
  );

  await pluginCommand(client, "models-local", "");
  await until("the table", async () => (await view(client)).includes('"nodeId":"table"'));
  check(
    "the status line names the loaded model",
    ((await until("the status segment", () => status(client))) ?? "").startsWith(
      "qwen2.5-coder:7b",
    ),
  );
  shot("local-models-3-panel.png");
  await viewAction(
    client,
    await until("the model choice", () => findAction(client, "local-models", /^model$/u)),
    { kind: "choice", optionId: "llama3.2:3b" },
  );
  await until("the details", async () => (await view(client)).includes("Context length"));
  check(
    "a picked model shows its details and a Remove button",
    (await view(client)).includes("Remove llama3.2:3b"),
  );
  shot("local-models-4-details.png", { rows: 70 });
  await viewAction(client, await findAction(client, "local-models", /^pullname$/u), {
    kind: "input",
    text: "phi4-mini",
  });
  await until("the Pull button", async () =>
    (await view(client)).includes("client:insert:/models-local pull phi4-mini"),
  );
  check(
    "typing a name offers Pull, a button that fills the message with the command",
    (await view(client)).includes('"label":"Pull"'),
  );
  shot("local-models-5-pull-button.png", { rows: 70 });
  // The commands the buttons fill in hand over to the tools, which ask first.
  await pluginCommand(client, "models-local", "pull phi4-mini");
  await until(
    "the pull the command handed over",
    () => (/POST \/api\/pull.*phi4-mini/u.test(readFileSync(requests, "utf8")) ? true : undefined),
    60000,
  );
  await pluginCommand(client, "models-local", "remove llama3.2:3b");
  await until(
    "the removal the command handed over",
    () =>
      /DELETE \/api\/delete.*llama3\.2:3b/u.test(readFileSync(requests, "utf8")) ? true : undefined,
    60000,
  );
  await sleep(1000);

  const served = readFileSync(requests, "utf8");
  log(`approvals: ${JSON.stringify(client.approvals)}`);
  log(`fake server log:\n${served}`);
  check(
    "each pull and removal reached the server once, with its model named in the body, after the person's approval",
    served
      .split("\n")
      .filter((line) => /POST \/api\/pull \{"model":"tinyllama:1b","stream":false\}/u.test(line))
      .length === 1 &&
      served
        .split("\n")
        .filter((line) => /DELETE \/api\/delete \{"model":"tinyllama:1b"\}/u.test(line)).length ===
        1 &&
      /DELETE \/api\/delete \{"model":"llama3.2:3b"\}/u.test(served) &&
      client.approvals.some((line) => line.includes("allowed tool.invoke localmodels.pull")),
  );
  shot("local-models-6-after.png", { rows: 70 });
}
