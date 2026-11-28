// openapi end to end over a fixture workspace: a petstore spec (yaml, with refs, a cycle, a duplicate
// and a missing operationId, an unused schema and an unresolved ref) and a Swagger 2 json. The model
// searches the operations, reads one in full (parameters, body schema, examples, curl) and validates
// the spec; `/api` draws the tags as a tree with method chips, a picked operation shows its parameters,
// body and example responses, the filter narrows the tree, Try it builds the curl command and, with the
// HTTP client package installed, offers the request to it (a client:insert intent carrying the call),
// and Check the spec lists the lint findings.
import { copyFileSync, mkdirSync } from "node:fs";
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../plugins/openapi/test/fixtures",
);

export const scripts = {
  "find the pet by id operation": {
    steps: [{ tool: "openapi.search", args: { query: "pet by id" } }],
    final: "Those are the operations.",
  },
  "show the create pet operation": {
    steps: [{ tool: "openapi.operation", args: { id: "createPet" } }],
    final: "That is the operation.",
  },
  "check the petstore spec": {
    steps: [{ tool: "openapi.validate", args: { spec: "openapi.yaml" } }],
    final: "Those are the problems.",
  },
};

/** The newest /api panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "openapi",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function openapi({ run, out, model, log }) {
  mkdirSync(join(run.workspace, "legacy"), { recursive: true });
  copyFileSync(join(FIXTURES, "petstore.yaml"), join(run.workspace, "openapi.yaml"));
  copyFileSync(join(FIXTURES, "legacy.json"), join(run.workspace, "legacy/swagger.json"));
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "openapi");
  await installPlugin(client, "http-client");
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
      result(/curl -X POST 'https:\/\/petstore\.example\.com\/v1\/pets'/u),
  );
  check(
    "validate found the duplicate id, the unresolved ref and the unused schema",
    result(/duplicate-operation-id/u) && result(/unresolved-ref/u) && result(/unused-schema/u),
  );
  shot("openapi-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "api", "");
  const listed = await view(client);
  check(
    "/api shows the spec, method chips and the tags as a tree with the first open",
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
    "Try it builds the curl command and, with the HTTP client installed, offers the call to it",
    (await view(client)).includes("curl -X POST 'https://petstore.example.com/v1/pets'") &&
      (await view(client)).includes("client:insert:payload:ask") &&
      (await view(client)).includes("Call http.request with"),
  );
  shot("openapi-4-try.png", { rows: 80 });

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
