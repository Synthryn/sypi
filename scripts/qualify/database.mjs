// database end to end on a SQLite file: the model looks at the schema, describes a table, queries and
// pages, is refused a delete through db.query, changes a row with db.execute (the approval shows the
// statement), and /db browses tables, previews one and runs a typed read-only query.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

const UPDATE = "UPDATE orders SET total = total + 1 WHERE id = 1";

export const scripts = {
  "look at the schema": {
    steps: [{ tool: "db.schema", args: {} }],
    final: "Those are the tables.",
  },
  "describe customers": {
    steps: [{ tool: "db.schema", args: { table: "customers" } }],
    final: "That is the customers table.",
  },
  "spend per customer": {
    steps: [
      {
        tool: "db.query",
        args: {
          sql: "SELECT c.name, count(*) AS orders, round(sum(o.total), 2) AS spent FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY c.id ORDER BY spent DESC",
        },
      },
    ],
    final: "Ada spends the most.",
  },
  "page the orders": {
    steps: [
      {
        tool: "db.query",
        args: { sql: "SELECT id, placed, total FROM orders ORDER BY id", limit: 8, offset: 8 },
      },
    ],
    final: "That is the second page.",
  },
  "delete the orders": {
    steps: [{ tool: "db.query", args: { sql: "DELETE FROM orders" } }],
    final: "The query tool refused the delete.",
  },
  "raise the first order": {
    steps: [{ tool: "db.execute", args: { sql: UPDATE } }],
    final: "The order is updated.",
  },
};

/** The newest /db panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "db",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

function makeDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total REAL, placed TEXT);
    INSERT INTO customers (id, email, name) VALUES (1, 'ada@example.com', 'Ada'), (2, 'bob@example.com', 'Bob'), (3, 'cy@example.com', NULL);
  `);
  const insert = db.prepare("INSERT INTO orders (customer_id, total, placed) VALUES (?, ?, ?)");
  for (let at = 1; at <= 24; at++)
    insert.run(1 + (at % 3), at * 12.5, `2026-02-${String(at).padStart(2, "0")}`);
  db.close();
}

export async function database({ run, out, model, log }) {
  const file = join(run.workspace, "shop.db");
  makeDatabase(file);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "database");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-database",
        packageId: "database",
        value: {
          connections: [{ id: "shop", kind: "sqlite", path: "shop.db" }],
          rows: 12,
          panelRows: 6,
        },
      },
    ],
    guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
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

  // connect() answers every plugin approval; this listener only remembers what each one asked for.
  const asked = [];
  peer.onPluginApproval((approval) => asked.push(approval.operation));

  for (const prompt of [
    "look at the schema",
    "describe customers",
    "spend per customer",
    "page the orders",
    "delete the orders",
    "raise the first order",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "db.schema listed both tables with their columns",
    result(/customers/u) && result(/id INTEGER PK, customer_id INTEGER, total REAL, placed TEXT/u),
  );
  check(
    "db.schema described customers: the unique index and its columns",
    result(/index sqlite_autoindex_customers_1/u) && result(/UNIQUE \(email\)/u),
  );
  check("the grouped query came back as a table", result(/"columns":\["name","orders","spent"\]/u));
  check(
    "the second page started at row 9 and named the next offset",
    result(/"summary":"rows 9-16, more follow"/u) && result(/offset 16/u),
  );
  check("db.query refused the delete", result(/db\.query runs read statements only/u));
  check(
    "db.execute changed one row",
    result(/1 row affected/u) &&
      new DatabaseSync(file, { readOnly: true })
        .prepare("SELECT total FROM orders WHERE id = 1")
        .get().total === 13.5,
  );
  check(
    "the orders were not deleted",
    new DatabaseSync(file, { readOnly: true }).prepare("SELECT count(*) AS n FROM orders").get()
      .n === 24,
  );
  check(
    "db.execute asked on its own (every call) and the approval carried the exact statement",
    asked.some((text) => text.includes('"everyCall":true') && text.includes(UPDATE)),
  );
  shot("database-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "db", "");
  const listed = await panel(client);
  check(
    "/db lists the tables and a query box",
    listed.includes("Tables (2)") &&
      listed.includes("customers  ·  table") &&
      listed.includes("Read-only query"),
  );
  await viewAction(
    client,
    await until("the customers button", () => findAction(client, "db", /^table:0$/u)),
    { kind: "press" },
  );
  await until("the table preview", async () => (await panel(client)).includes("ada@example.com"));
  shot("database-2-panel-table.png");
  await viewAction(client, await until("the query box", () => findAction(client, "db", /^sql$/u)), {
    kind: "input",
    text: "SELECT id, total FROM orders ORDER BY total DESC",
  });
  await until("the query result", async () => (await panel(client)).includes("Next rows"));
  check("the typed query shows its first six rows", (await panel(client)).includes("300"));
  shot("database-3-panel-query.png");
  await viewAction(client, await until("the query box", () => findAction(client, "db", /^sql$/u)), {
    kind: "input",
    text: "DROP TABLE orders",
  });
  await until("the refusal", async () => (await panel(client)).includes("read statements only"));
  check(
    "the panel refuses a drop too",
    new DatabaseSync(file, { readOnly: true }).prepare("SELECT count(*) AS n FROM orders").get()
      .n === 24,
  );
}
