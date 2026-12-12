// openapi end to end over a fixture workspace: a petstore spec (yaml, with refs, a cycle, a duplicate
// and a missing operationId, an unused schema and an unresolved ref) pointed at a fake pet store, and a
// Swagger 2 json. The model searches the operations, reads one in full (parameters, body schema,
// examples, curl) and validates the spec; `/openapi` draws the tags as a tree with method chips, a picked
// operation shows its parameters, body and example responses, the filter narrows the tree and Check the
// spec lists the lint findings. Try it builds the curl command; after the guided "Connect an HTTP API"
// form (destinations and a Bearer token the host adds) Send puts the exact request on an approval card,
// Approve sends it and the panel shows the status, headers and body, and a discarded request never
// reaches the server. Captures at 150x44 and 45x60.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../plugins/openapi/test/fixtures",
);

const TOKEN = "qualify-token-1234";

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

export const scripts = {
  "find the pet by id operation": {
    steps: [{ tool: "openapi_search", args: { query: "pet by id" } }],
    final: "Those are the operations.",
  },
  "show the create pet operation": {
    steps: [{ tool: "openapi_describe", args: { id: "createPet" } }],
    final: "That is the operation.",
  },
  "check the petstore spec": {
    steps: [{ tool: "openapi_validate", args: { spec: "openapi.yaml" } }],
    final: "Those are the problems.",
  },
};

/** The newest /openapi panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "openapi",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function openapi({ run, out, model, log }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/v1`;
  const requests = join(out, "openapi-requests.log");
  writeFileSync(requests, "");
  const fake = await spawnHelper(
    "fake-openapi.mjs",
    { QUALIFY_OPENAPI_PORT: String(port), QUALIFY_OPENAPI_LOG: requests },
    "fake openapi up",
  );
  process.once("exit", () => void fake.stop());
  mkdirSync(join(run.workspace, "legacy"), { recursive: true });
  writeFileSync(
    join(run.workspace, "openapi.yaml"),
    readFileSync(join(FIXTURES, "petstore.yaml"), "utf8")
      .replace("https://petstore.example.com/v1", base)
      .replace("  - url: http://localhost:4010/v1\n", ""),
  );
  copyFileSync(join(FIXTURES, "legacy.json"), join(run.workspace, "legacy/swagger.json"));
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "openapi");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 12,
        ...options,
      }),
    );

  for (const prompt of [
    "find the pet by id operation",
    "show the create pet operation",
    "check the petstore spec",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "the search ranked showPetById first and named its spec",
    result(/"columns":\["spec","id","method","path","tags","summary"\]/u) &&
      result(/\["openapi\.yaml","showPetById","GET","\/pets\/\{petId\}"/u),
  );
  check(
    "the operation came with auth, the body schema, an example and a curl command",
    result(/Auth: bearerAuth \(token in the Authorization header\)/u) &&
      result(/name: string; \/\/ What the pet is called/u) &&
      result(/curl -X POST 'http:\/\/127\.0\.0\.1:\d+\/v1\/pets'/u),
  );
  check(
    "validate found the duplicate id, the unresolved ref and the unused schema",
    result(/duplicate-operation-id/u) && result(/unresolved-ref/u) && result(/unused-schema/u),
  );
  shot("openapi-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "openapi", "");
  const listed = await view(client);
  check(
    "/openapi shows the spec, method chips and the tags as a tree with the first open",
    listed.includes("Petstore") &&
      listed.includes('"kind":"badges"') &&
      listed.includes("GET 5") &&
      listed.includes('"id":"t0/o0"') &&
      listed.includes("▸ owners (1)"),
  );
  shot("openapi-2-panel.png");

  await viewAction(
    client,
    await until("the tree", () => findAction(client, "openapi", /^tree$/u)),
    {
      kind: "choice",
      optionId: "t0/o1",
    },
  );
  await until("the operation's detail", async () => (await view(client)).includes("body-schema"));
  check(
    "a picked operation shows its body schema, example and the auth it needs",
    (await view(client)).includes("owner?: Owner {") &&
      (await view(client)).includes("Auth: bearerAuth"),
  );
  shot("openapi-3-operation.png", { rows: 70 });

  await viewAction(client, await until("Try it", () => findAction(client, "openapi", /^try$/u)), {
    kind: "press",
  });
  await until("the form", async () => (await view(client)).includes("tryit"));
  check(
    "Try it builds the curl command for the fake server's address",
    (await view(client)).includes(`curl -X POST '${base}/pets'`),
  );
  shot("openapi-4-try.png", { rows: 80 });

  // Connect the fake server through the guided form (destinations and a Bearer token the host adds).
  shot("openapi-5-setup.png", {
    keys: ["\x10", "Connect an HTTP API", "\r", base, "\t", "pets", "\t", TOKEN, "\t", "\t", "\r"],
    settle: 2.5,
    timeout: 90,
  });
  await pluginCommand(client, "openapi", "");
  await sleep(1500);
  const press = async (id) => {
    const found = await until(id, () => findAction(client, "openapi", new RegExp(`^${id}$`, "u")));
    await viewAction(client, found, { kind: "press" });
    await sleep(1500);
  };
  const sizes = { "150x44": { cols: 150, rows: 44 }, "45x60": { cols: 45, rows: 60 } };
  const shots = (name) => {
    for (const [size, box] of Object.entries(sizes))
      shot(`openapi-${name}-${size}.png`, { ...box, timeout: 40 });
  };

  await press("send");
  await until("the approval card", async () => (await view(client)).includes("approve-request"));
  check(
    "Send put the exact request on an approval card and sent nothing yet",
    (await view(client)).includes(`POST ${base}/pets`) &&
      (await view(client)).includes("Content-Type: application/json") &&
      !readFileSync(requests, "utf8").includes("POST /v1/pets"),
  );
  shots("6-card");
  await press("approve");
  await until("the reply", async () => (await view(client)).includes("reply-body"));
  check(
    "Approve sent it and the panel shows the status, the response headers and the body",
    (await view(client)).includes("201 Created") &&
      (await view(client)).includes("x-request-id") &&
      (await view(client)).includes('\\"id\\": 7'),
  );
  shots("7-reply");
  await press("send");
  await press("discard");
  const served = readFileSync(requests, "utf8");
  log(`fake server log:\n${served}`);
  const posts = served.split("\n").filter((line) => /^\S+ POST \/v1\/pets /u.test(line));
  check(
    "the fake server got one POST, with the stored token added by the host and the package's User-Agent; the discarded one never arrived",
    posts.length === 1 &&
      posts[0].includes("authorization=Bearer qua...") &&
      posts[0].includes("ua=sypi-openapi") &&
      posts[0].includes('body={"name"'),
  );

  await viewAction(
    client,
    await until("the filter", () => findAction(client, "openapi", /^filter$/u)),
    {
      kind: "input",
      text: "owner",
    },
  );
  await until("the filtered tree", async () => !(await view(client)).includes("t0/o1"));
  check(
    "the filter narrowed the tree to the owner operation",
    (await view(client)).includes("Find an owner"),
  );

  await viewAction(
    client,
    await until("Check the spec", () => findAction(client, "openapi", /^lint$/u)),
    {
      kind: "press",
    },
  );
  await until("the findings", async () => (await view(client)).includes("4 errors"));
  check(
    "Check the spec lists the findings with their counts",
    (await view(client)).includes("unused-schema") && (await view(client)).includes("3 warnings"),
  );
  shot("openapi-5-check.png", { rows: 80 });
}
