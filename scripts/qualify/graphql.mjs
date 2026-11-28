// GraphQL end to end: the guided "Connect an HTTP API" form typed in the client (the endpoint and a
// Bearer token the host adds), model calls (the schema overview, one type, a query with a variable and a
// list result, a query the offline check turns away, a mutation refused by graphql.query and run by
// graphql.mutate with approval), and the /gql panel: the type list, a picked type and field, a query
// written from a field, Run (JSON and a table), a mutation held for confirmation. fake-graphql.mjs logs
// every request it received to graphql-requests.log.
import { appendFileSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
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

const TOKEN = "graphql_qualify_token";
const SCHEMA = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../plugins/graphql/test/fixtures/schema.graphql",
);

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
// The setup form names the endpoint's address, so its port is chosen when this module loads.
const PORT = await freePort();
const call = (tool, args) => ({ tool, args });
export const scripts = {
  "show the schema": call("graphql.schema", {}),
  "show the user type": call("graphql.schema", { type: "User" }),
  "list the users": call("graphql.query", {
    query: "query Users($first: Int) { users(first: $first) { id name role } }",
    variables: '{"first": 2}',
  }),
  "list users with a typo": call("graphql.query", { query: "{ users { id nme } }" }),
  "create a user with query": call("graphql.query", {
    query: 'mutation { createUser(input: {name: "Alan"}) { id name } }',
  }),
  "create a user": call("graphql.mutate", {
    query: 'mutation { createUser(input: {name: "Alan"}) { id name } }',
  }),
};

export async function graphql({ run, out, model, log }) {
  const requests = join(out, "graphql-requests.log");
  writeFileSync(requests, "");
  copyFileSync(SCHEMA, join(run.workspace, "schema.graphql"));
  const fake = await spawnHelper(
    "fake-graphql.mjs",
    { QUALIFY_GQL_PORT: String(PORT), QUALIFY_GQL_LOG: requests },
    "fake graphql up",
  );
  try {
    await scenario({ run, out, model, log, requests });
  } finally {
    fake.stop();
  }
}

/** The newest /gql panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "graphql",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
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
  await installPlugin(client, "graphql");
  log("plugin installed");
  // The guided form, typed as a person would: address, name, token, then Connect.
  shot("graphql-1-setup.png", {
    keys: [
      "\x10",
      "Connect an HTTP API",
      "\r",
      `http://127.0.0.1:${PORT}/graphql`,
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
  for (const prompt of [
    "show the schema",
    "show the user type",
    "list the users",
    "list users with a typo",
    "create a user with query",
    "create a user",
  ])
    await sendMessage(client, prompt);
  shot("graphql-2-transcript.png", { rows: 90 });
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "the overview names the roots and lists the types, the User type reads as SDL",
    results.some((r) => r.summary?.includes("query Query, mutation Mutation")) &&
      results.some((r) => r.text?.includes("type User implements Node {")),
  );
  check(
    "the list query returned JSON and a table",
    results.some(
      (r) =>
        r.status === "ok" &&
        r.columns?.join() === "id,name,role" &&
        r.rows?.length === 2 &&
        r.text.includes('"name": "Grace"'),
    ),
  );
  check(
    "a query with a misspelled field was turned away offline with the problem named",
    results.some((r) => r.status === "invalid" && r.errors?.[0]?.includes('field "nme"')),
  );
  check(
    "graphql.query refused the mutation and graphql.mutate ran it",
    results.some((r) => r.refused && r.summary?.includes("graphql.mutate")) &&
      results.some((r) => r.status === "ok" && r.text?.includes('"name": "Alan"')),
  );

  await pluginCommand(client, "gql", "");
  await until("the type list", async () => (await view(client)).includes('"nodeId":"types"'));
  shot("graphql-3-panel.png");
  await viewAction(
    client,
    await until("the types", () => findAction(client, "graphql", /^types$/u)),
    {
      kind: "choice",
      optionId: "Query",
    },
  );
  await viewAction(
    client,
    await until("the fields", () => findAction(client, "graphql", /^field$/u)),
    {
      kind: "choice",
      optionId: "users",
    },
  );
  await until("the insert button", () => findAction(client, "graphql", /^insert$/u));
  check(
    "a picked field shows its arguments and the button that writes a query for it",
    (await view(client)).includes("first: Int = 10"),
  );
  await viewAction(client, await findAction(client, "graphql", /^insert$/u), { kind: "press" });
  await until("the written query", async () => (await view(client)).includes("query Users"));
  await viewAction(client, await findAction(client, "graphql", /^run$/u), { kind: "press" });
  await until("the result", async () => (await view(client)).includes('"nodeId":"table"'));
  check(
    "Run shows the result as JSON code and a table",
    (await view(client)).includes('"kind":"code"') &&
      (await view(client)).includes("linus@example.org"),
  );
  shot("graphql-4-result.png", { rows: 90 });

  await viewAction(client, await findAction(client, "graphql", /^query$/u), {
    kind: "input",
    text: 'mutation Make { createUser(input: {name: "Barbara"}) { id name } }',
  });
  await viewAction(client, await findAction(client, "graphql", /^run$/u), { kind: "press" });
  await until("the confirmation", () => findAction(client, "graphql", /^send$/u));
  check(
    "a mutation in the panel waits for the person's word",
    (await view(client)).includes("changes data on the server") &&
      !readFileSync(requests, "utf8").includes("Barbara"),
  );
  shot("graphql-5-confirm.png", { rows: 90 });
  await viewAction(client, await findAction(client, "graphql", /^send$/u), { kind: "press" });
  await until("the mutation's result", async () => (await view(client)).includes("Barbara"));
  await viewAction(client, await findAction(client, "graphql", /^source$/u), {
    kind: "choice",
    optionId: "s1",
  });
  await until("the introspection", () => readFileSync(requests, "utf8").includes("introspection"));
  await until("the endpoint's types", async () => (await view(client)).includes("introspect http"));
  await sleep(500);
  shot("graphql-6-introspected.png", { rows: 60 });

  const served = readFileSync(requests, "utf8");
  log(`approvals: ${JSON.stringify(client.approvals)}`);
  log(`fake server log:\n${served}`);
  const sent = served.split("\n").filter((line) => /POST \/graphql/u.test(line));
  check(
    "every request carried the stored token as an Authorization header",
    sent.length > 0 && sent.every((line) => line.includes("auth=Bearer grap")),
  );
  check(
    "picking the endpoint as the schema source introspected it through the destination",
    sent.some((line) => line.includes("introspection")) &&
      (await view(client)).includes('"selectedId":"s1"'),
  );
  check(
    "the typo query never reached the server and each mutation arrived once",
    !served.includes("nme") &&
      sent.filter((line) => line.includes('name: "Alan"')).length === 1 &&
      sent.filter((line) => line.includes('name: "Barbara"')).length === 1,
  );
}
