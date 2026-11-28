// logs-search end to end over fixture logs: a workspace log file and a fake journalctl (a shell script
// found through the `path` setting). The model lists the sources, searches the file (repeats folded with
// a count, the password hidden) and the journal; `/logs` shows the counts and the grouped table, a
// pressed row shows its context and the ask button (a client:insert intent carrying the question), the
// level filter narrows the table, and Tail registers a job in the Jobs tray.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const APP_LOG = [
  "2026-11-28T10:00:00Z INFO server started on port 8080",
  "2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432 (attempt 1)",
  "2026-11-28T10:00:10Z ERROR db connection refused 10.0.0.5:5432 (attempt 2)",
  "    at connect (db.js:42)",
  "2026-11-28T10:00:15Z WARN slow request took 2300ms",
  "2026-11-28T10:30:00Z ERROR db connection refused 10.0.0.6:5432 (attempt 9)",
  "2026-11-28T11:00:00Z ERROR login failed password=hunter2-secret for user alice",
  "2026-11-28T11:50:00Z FATAL out of memory",
  "",
].join("\n");
const JOURNALCTL = `#!/bin/sh
echo "2026-11-28T11:00:00+0000 host nginx[1]: connect() failed (111: Connection refused) ERROR"
echo "2026-11-28T11:05:00+0000 host nginx[1]: worker started INFO"
`;

export const scripts = {
  "list the log sources": {
    steps: [{ tool: "logs.sources", args: {} }],
    final: "Those are the sources.",
  },
  "search the app log": {
    steps: [{ tool: "logs.search", args: { source: "app" } }],
    final: "Those are the errors.",
  },
  "search the journal for refused": {
    steps: [{ tool: "logs.search", args: { source: "web", query: "refused", since: "10000d" } }],
    final: "The journal shows refused connections.",
  },
};

/** The newest /logs panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "logs",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function logsSearch({ run, out, model, log }) {
  const bin = join(run.workspace, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "journalctl"), JOURNALCTL);
  chmodSync(join(bin, "journalctl"), 0o755);
  mkdirSync(join(run.workspace, "logs"), { recursive: true });
  writeFileSync(join(run.workspace, "logs/app.log"), APP_LOG);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "logs-search");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-logs-search",
        packageId: "logs-search",
        value: {
          path: [bin],
          sources: [
            { name: "app", kind: "file", target: "logs/*.log" },
            { name: "web", kind: "journal", target: "nginx.service" },
          ],
          contextLines: 1,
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

  for (const prompt of [
    "list the log sources",
    "search the app log",
    "search the journal for refused",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check("logs.sources listed both sources", result(/"web"/u) && result(/nginx\.service/u));
  check(
    "the app search folded the db errors into one row with a count of 3",
    result(/"columns":\["level","count","first seen","last seen","message","source"\]/u) &&
      result(/\["error","3","2026-11-28T10:00:05Z","2026-11-28T10:30:00Z"/u),
  );
  check(
    "the match came with its context and the password stayed hidden",
    result(/> 2026-11-28T10:00:05Z ERROR db connection refused/u) &&
      result(/password=\[redacted\]/u) &&
      !result(/hunter2-secret/u),
  );
  check("the journal search read journald lines", result(/Connection refused/u));
  shot("logs-search-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "logs", "app");
  const listed = await view(client);
  check(
    "/logs shows the counts, the table and the pickers",
    listed.includes("6 matches") &&
      listed.includes('"kind":"table"') &&
      listed.includes("level:fatal") &&
      listed.includes("pick:0"),
  );
  shot("logs-search-2-panel.png");

  await viewAction(
    client,
    await until("the first row button", () => findAction(client, "logs", /^pick:0$/u)),
    { kind: "press" },
  );
  await until("the row's context", async () =>
    (await view(client)).includes("client:insert:Investigate this error from app (seen 3x"),
  );
  check(
    "the pressed row shows its context and the ask button carries the question",
    (await view(client)).includes("(attempt 1)") &&
      (await view(client)).includes("Ask the agent about this error"),
  );
  shot("logs-search-3-detail.png");

  await viewAction(
    client,
    await until("the fatal filter", () => findAction(client, "logs", /^level:fatal$/u)),
    { kind: "press" },
  );
  await until(
    "only the fatal row",
    async () =>
      (await view(client)).includes("1 fatal") && !(await view(client)).includes("pick:1"),
  );
  check(
    "the level filter narrowed the table to the fatal line",
    (await view(client)).includes("out of memory"),
  );
  shot("logs-search-4-filtered.png");

  await viewAction(client, await until("Tail", () => findAction(client, "logs", /^tail$/u)), {
    kind: "press",
  });
  await until("the tail job", async () =>
    (await view(client)).includes("Tailing app in the Jobs tray"),
  );
  check(
    "Tail registered a host job and the panel names it",
    (await view(client)).includes("as c1"),
  );
}
