// HTTP client end to end: the guided "Connect an HTTP API" form typed in the client (five
// destinations and a Bearer token the host adds), model tool calls (an environment, a saved request,
// GET, PUT with a JSON body, DELETE, a run twice with a change between, a diff of the runs, a curl
// import), the /http panel; fake-api.mjs logs every request it received to http-requests.log.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  capture,
  check,
  click,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  spawnHelper,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const TOKEN = "http_client_qualify_token";

const mark = (file, text) =>
  appendFileSync(file, `${new Date().toISOString().slice(11, 23)} -- ${text}\n`);

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
// The scripts name the API's address, so its port is chosen when this module loads.
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/v1/`;
const call = (tool, args) => ({ tool, args });
export const scripts = {
  "set up the dev environment": call("http.env.set", {
    env: "dev",
    name: "root",
    value: BASE,
    activate: true,
  }),
  "save the item request": call("http.saved.save", {
    name: "item",
    url: "{{root}}items/7",
    description: "One item",
  }),
  "fetch item seven": call("http.get", { url: `${BASE}items/7` }),
  "run the saved item": call("http.run", { name: "item" }),
  "rename item seven": call("http.request", {
    method: "PUT",
    url: `${BASE}items/7`,
    json: '{"name":"gadget","price":14.0}',
  }),
  "compare the runs": call("http.history", { name: "item" }),
  "remove item seven": call("http.request", { method: "DELETE", url: `${BASE}items/7` }),
  "run the imported": call("http.run", { name: "POST /v1/items" }),
  "import the curl": call("http.import", {
    text: `curl -X POST ${BASE}items -H 'Authorization: Bearer leaked' -H 'Content-Type: application/json' -d '{"name":"new"}'`,
  }),
};

export async function httpClient({ run, out, model, log }) {
  const requests = join(out, "http-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-api.mjs",
    { QUALIFY_API_PORT: String(PORT), QUALIFY_API_LOG: requests },
    "fake api up",
  );
  try {
    await scenario({ run, out, model, log, requests });
  } finally {
    await fake.stop();
  }
}

async function scenario({ run, out, model, log, requests }) {
  const shot = (name, options) => {
    mark(requests, `capture ${name} start`);
    log(capture(run, join(out, name), options));
    mark(requests, `capture ${name} end`);
  };
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "http-client");
  log("plugin installed");
  // Checkpoint 1: the guided form, typed as a person would: address, name, token, then Connect.
  shot("http-1-setup.png", {
    keys: [
      "\x10",
      "Connect an HTTP API",
      "\r",
      `http://127.0.0.1:${PORT}/v1`,
      "\t",
      "demo",
      "\t",
      TOKEN,
      "\t",
      "\t",
      "\r",
    ],
    settle: 2.5,
    timeout: 90,
  });
  for (const prompt of ["set up the dev environment", "save the item request"])
    await sendMessage(client, prompt);
  await sendMessage(client, "fetch item seven");
  shot("http-2-get.png", {
    settle: 2.5,
    rows: 60,
    cellsOnly: true,
    timeout: 25,
    keys: [click(10, 38)],
  });
  await sendMessage(client, "run the saved item");
  await sendMessage(client, "rename item seven");
  await sendMessage(client, "run the saved item");
  await sendMessage(client, "compare the runs");
  shot("http-3-history.png", {
    settle: 2.5,
    rows: 60,
    cellsOnly: true,
    timeout: 25,
    keys: [click(10, 45)],
  });
  await sendMessage(client, "import the curl");
  await sendMessage(client, "run the imported");
  await sendMessage(client, "remove item seven");
  await pluginCommand(client, "http");
  await sleep(2500);
  shot("http-4-panel.png", { settle: 2.5, cellsOnly: true, timeout: 25 });
  const served = readFileSync(requests, "utf8");
  log(`approvals: ${JSON.stringify(client.approvals)}`);
  log(`fake server log:\n${served}`);
  // A tool row's content is the result JSON the model received.
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "every request carried the stored token as an Authorization header, and none a cookie",
    served
      .split("\n")
      .filter((line) => /(GET|PUT|DELETE|POST) \/v1/u.test(line))
      .every((line) => line.includes("auth=Bearer http") && line.includes("cookie=-")),
  );
  check(
    "the fake API received GET, PUT with the JSON body, DELETE and the imported POST",
    ["GET /v1/items/7", "PUT /v1/items/7", "DELETE /v1/items/7", "POST /v1/items"].every((needle) =>
      served.includes(needle),
    ) &&
      served.includes('{"name":"gadget","price":14.0}') &&
      served.includes('{"name":"new"}'),
  );
  check("the credential in the curl command was not kept", !served.includes("leaked"));
  check(
    "the GET result is a card: status, tone and the pretty-printed body",
    results.some(
      (r) => r.status === "200 OK" && r.tone === "success" && r.text.includes('"price": 12.5'),
    ),
  );
  check(
    "the second run of the saved request says what changed",
    results.some((r) =>
      r.meta?.some((m) => m.key === "Since last run" && m.value.includes("body +1 −1")),
    ),
  );
  check(
    "the history result diffs the two runs",
    results.some((r) => r.summary?.includes("#1 → #2") && r.text?.includes('+  "version": 2')),
  );
  check(
    "the DELETE answered 204 No Content",
    results.some((r) => r.status === "204 No Content"),
  );
}
