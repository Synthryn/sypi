// api-mock end to end over a fixture workspace: the model starts the mock from the petstore spec
// (a host job), real HTTP requests reach it (the spec's example, a value made from the schema, an
// override from the workspace file, a documented 404), the model reads the request log, and /mock shows
// the running server with the request table and a chosen request's bodies. The errorRate and latency
// settings change the answers at the next /mock use, and Stop closes the port.
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../plugins/api-mock/test/fixtures",
);

export const scripts = {
  "start the mock api": {
    steps: [{ tool: "mock.start", args: {} }],
    final: "The mock is running.",
  },
  "read the mock requests": {
    steps: [{ tool: "mock.requests", args: { limit: 10 } }],
    final: "Those are the requests.",
  },
};

/** The newest /mock panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "mock",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

const reachable = (url) =>
  fetch(url).then(
    () => true,
    () => false,
  );

export async function apiMock({ run, out, model, log }) {
  copyFileSync(join(FIXTURES, "petstore.yaml"), join(run.workspace, "openapi.yaml"));
  mkdirSync(join(run.workspace, ".sypi"), { recursive: true });
  writeFileSync(
    join(run.workspace, ".sypi/api-mock.json"),
    JSON.stringify({ "DELETE /pets/{petId}": { status: 409, body: { error: "pet is busy" } } }),
  );
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "api-mock");
  await sleep(1500);
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-api-mock", packageId: "api-mock", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 60,
        cellsOnly: true,
        timeout: 15,
        ...options,
      }),
    );
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please start the mock api");
  const started = (await results())[0] ?? "";
  const base = /http:\/\/127\.0\.0\.1:\d+/u.exec(started)?.[0];
  check(
    "mock.start returned a loopback URL and the routes",
    base !== undefined && started.includes("/v1/pets/{petId}"),
  );
  if (base === undefined) return stop();

  const get = async (path, init) => {
    const response = await fetch(`${base}${path}`, init);
    return { status: response.status, body: await response.text() };
  };
  const listed = await get("/v1/pets?limit=1", {
    headers: { authorization: "Bearer qualify-secret" },
  });
  check(
    "the spec's example answers GET /v1/pets",
    listed.status === 200 && listed.body.includes('"name":"Rex"'),
  );
  const made = await get("/v1/pets/3");
  const again = await get("/v1/pets/3");
  check(
    "a value made from the schema is the same again (seeded)",
    made.status === 200 && made.body.includes('"id"') && made.body === again.body,
  );
  const busy = await get("/v1/pets/3", { method: "DELETE" });
  check(
    "the overrides file answers DELETE with 409",
    busy.status === 409 && busy.body.includes("pet is busy"),
  );
  const missing = await get("/v1/pets/3", { headers: { "x-mock-status": "404" } });
  check("x-mock-status picks the documented 404", missing.status === 404);

  await sendMessage(client, "please read the mock requests");
  const read = (await results()).at(-1) ?? "";
  check(
    "mock.requests lists the requests newest first",
    read.includes("5 requests") &&
      /#5 GET \/v1\/pets\/3 404/u.test(read) &&
      /#3 GET \/v1\/pets\/3 200/u.test(read),
  );
  check("the credential never reached the model", !read.includes("qualify-secret"));
  shot("api-mock-1-transcript.png", { rows: 70 });

  await pluginCommand(client, "mock", "");
  const opened = await panel(client);
  check(
    "/mock shows Running, the address and the request table",
    opened.includes('"Running"') &&
      opened.includes(base) &&
      opened.includes('"kind":"table"') &&
      opened.includes("/v1/pets?limit=1") &&
      opened.includes("409"),
  );
  check("the panel hides the credential", !opened.includes("qualify-secret"));
  shot("api-mock-2-panel.png");

  await viewAction(
    client,
    await until("the request choice", () => findAction(client, "mock", /^request$/u)),
    {
      kind: "choice",
      optionId: "1",
    },
  );
  await until("the request detail", async () => (await panel(client)).includes("Request #1"));
  const detail = await panel(client);
  check(
    "a chosen request shows its headers (credential hidden) and both bodies",
    detail.includes("authorization: [redacted]") &&
      detail.includes("Rex") &&
      !detail.includes("qualify-secret"),
  );
  shot("api-mock-3-detail.png", { rows: 80 });

  await configure({ errorRate: 100, errorStatus: 503, latencyMs: 300 });
  await pluginCommand(client, "mock", "");
  const began = Date.now();
  const failed = await get("/v1/pets");
  check(
    "the new settings inject a 503 after the latency",
    failed.status === 503 && failed.body.includes("injected") && Date.now() - began >= 290,
  );
  await viewAction(client, await until("Refresh", () => findAction(client, "mock", /^refresh$/u)), {
    kind: "press",
  });
  await until(
    "the injected request",
    async () => (await panel(client)).includes("injected") || (await panel(client)).includes("503"),
  );
  shot("api-mock-4-errors.png", { rows: 80 });

  await viewAction(
    client,
    await until("the Stop button", () => findAction(client, "mock", /^stop$/u)),
    {
      kind: "press",
    },
  );
  await until("the server to end", async () => !(await reachable(`${base}/v1/pets`)));
  check("Stop closed the port", !(await reachable(`${base}/v1/pets`)));
  check("the panel says it is stopped", (await panel(client)).includes('"Stopped"'));
  stop();
}
