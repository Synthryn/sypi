// db-migrations end to end on the real runtime with a fake knex on the plugin's PATH: the model reads the
// status (migrations in order, applied/pending), /migrate draws the panel with the table, the SQL of the
// first pending migration and the apply / rollback / create buttons, a choice shows another migration,
// `/migrate apply` hands the run to migrations.apply as a model-free run (consent asked, a host job), the
// model rolls one back, and a production-looking DATABASE_URL makes the model's apply refuse.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** A knex that lists three migrations (all applied once `migrate:latest` ran) and logs what it was asked. */
const FAKE_KNEX = (log, applied) => `#!/bin/sh
case "$1" in
  migrate:list)
    if [ -e "${applied}" ]; then
      printf 'Found 3 Completed Migration file/files.\\n20240101_create_users.js\\n20240102_add_posts.js\\n20240103_add_idx.js\\n'
    else
      printf 'Found 2 Completed Migration file/files.\\n20240101_create_users.js\\n20240102_add_posts.js\\nFound 1 Pending Migration file/files.\\n20240103_add_idx.js\\n'
    fi ;;
  migrate:latest) echo "$@" >> "${log}"; sleep 1; touch "${applied}"; echo "Batch 2 run: 1 migrations" ;;
  migrate:rollback) echo "$@" >> "${log}"; echo "Batch 1 rolled back: 1 migrations" ;;
  *) exit 9 ;;
esac
`;

const MIGRATIONS = {
  "knexfile.js": "module.exports = { client: 'pg' };\n",
  "migrations/20240101_create_users.js":
    "exports.up = (k) => k.schema.createTable('users', (t) => t.increments());\n",
  "migrations/20240102_add_posts.js":
    "exports.up = (k) => k.schema.createTable('posts', (t) => t.increments());\n",
  "migrations/20240103_add_idx.js":
    "exports.up = (k) => k.raw('create index idx on posts (id)');\n",
};
const LOCAL = "DATABASE_URL=postgres://app:secret-pw@localhost:5432/app_dev\n";
const PROD = "DATABASE_URL=postgres://app:secret-pw@db.prod.example.com:5432/shop\n";

export const scripts = {
  "show the migration status": {
    steps: [{ tool: "migrations.status", args: {} }],
    final: "That is the migration status.",
  },
  "roll back the last migration": {
    steps: [{ tool: "migrations.apply", args: { action: "rollback" } }],
    final: "Rolled back.",
  },
  "apply the migrations to production": {
    steps: [{ tool: "migrations.apply", args: { action: "apply" } }],
    final: "That was refused.",
  },
};

/** The newest /migrate panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "migrations",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function dbMigrations({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "db-migrations");
  const bin = join(run.workspace, ".fake-bin");
  const calls = join(run.workspace, "knex.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "knex"), FAKE_KNEX(calls, join(run.workspace, ".applied")));
  chmodSync(join(bin, "knex"), 0o755);
  for (const [path, text] of Object.entries(MIGRATIONS)) {
    mkdirSync(join(run.workspace, path, ".."), { recursive: true });
    writeFileSync(join(run.workspace, path), text);
  }
  writeFileSync(join(run.workspace, ".env"), LOCAL);
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-db-migrations",
        packageId: "db-migrations",
        value: { path: [bin], waitSeconds: 10, cacheSeconds: 0 },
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
  const stop = autoApprove(client);

  await sendMessage(client, "please show the migration status");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "migrations.status listed the migrations in order with applied and pending",
    tools.some(
      (entry) =>
        /20240101_create_users/u.test(entry.content) &&
        /20240102_add_posts/u.test(entry.content) &&
        /20240103_add_idx/u.test(entry.content) &&
        /applied/u.test(entry.content) &&
        /pending/u.test(entry.content),
    ),
  );
  shot("db-migrations-1-transcript.png", { rows: 80 });

  await pluginCommand(client, "migrate", "");
  const listed = await panel(client);
  check(
    "/migrate draws the table, the chips and the SQL of the pending migration",
    listed.includes("20240103_add_idx") &&
      listed.includes('"label":"pending 1"') &&
      listed.includes("create index idx on posts (id)"),
  );
  check(
    "the apply, rollback buttons carry their prepared commands",
    (await findAction(client, "migrations", /^client:insert:\/migrate apply$/u)) !== undefined &&
      (await findAction(client, "migrations", /^client:insert:\/migrate rollback$/u)) !== undefined,
  );
  shot("db-migrations-2-panel.png");

  await viewAction(
    client,
    await until("the migration choice", () => findAction(client, "migrations", /^select$/u)),
    { kind: "choice", optionId: "20240101_create_users" },
  );
  await until("the first migration's text", async () =>
    (await panel(client)).includes("createTable('users'"),
  );
  check(
    "choosing a migration shows its text",
    (await panel(client)).includes("createTable('users'"),
  );
  shot("db-migrations-3-selected.png");

  await pluginCommand(client, "migrate", "apply");
  await until("the apply command's job", () => (existsSync(calls) ? true : undefined), 60000);
  check(
    "/migrate apply ran knex migrate:latest through migrations.apply",
    readFileSync(calls, "utf8").includes("migrate:latest"),
  );
  await until("the apply result in the conversation", async () =>
    (await transcript(client)).some(
      (entry) =>
        entry.kind === "assistant" &&
        /Migration apply succeeded/u.test(entry.content ?? entry.text ?? ""),
    ),
  );

  await sendMessage(client, "please roll back the last migration");
  check(
    "the model's rollback ran knex migrate:rollback",
    readFileSync(calls, "utf8").includes("migrate:rollback"),
  );
  shot("db-migrations-4-rollback.png", { rows: 80 });

  writeFileSync(join(run.workspace, ".env"), PROD);
  await sendMessage(client, "please apply the migrations to production");
  check(
    "a production-looking address makes the model's apply refuse, running nothing",
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .some((entry) => /looks like production/u.test(entry.content)) &&
      readFileSync(calls, "utf8")
        .split("\n")
        .filter((line) => line.includes("migrate:latest")).length === 1,
  );
  shot("db-migrations-5-guard.png", { rows: 80 });
  stop();
}
