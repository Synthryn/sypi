// log-tail end to end over a workspace log file: the model reads the latest error lines of the file and of
// the running tail (secrets hidden, JSON lines pretty-printed); `/tail logs/app.log` follows the file as a
// host job and shows the colour-coded lines, new lines appear on Refresh, Pause freezes the view, a level
// button and `/tail filter` narrow it, a pressed line shows its surrounding lines with the ask button (a
// payload the client inserts), Bookmark marks it, and a rotated file is followed on from the new file.
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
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
  "2026-11-28T10:00:05Z ERROR db connection refused 10.0.0.5:5432",
  "    at connect (db.js:42)",
  "2026-11-28T10:00:15Z WARN slow request took 2300ms",
  '{"time":"2026-11-28T10:01:00Z","level":"error","msg":"charge failed","order":17,"reason":"card declined"}',
  "2026-11-28T10:02:00Z DEBUG cache warm",
  "2026-11-28T10:03:00Z ERROR login failed password=hunter2-secret for user alice",
  "",
].join("\n");

export const scripts = {
  "read the app log": {
    steps: [{ tool: "tail.read", args: { source: "logs/app.log", filter: "error", lines: 10 } }],
    final: "Those are the errors.",
  },
  "read the running tail": {
    steps: [{ tool: "tail.read", args: { filter: "rotated" } }],
    final: "That is the new line.",
  },
};

/** The newest /tail panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "tail",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function logTail({ run, out, model, log }) {
  const logs = join(run.workspace, "logs");
  mkdirSync(logs, { recursive: true });
  const file = join(logs, "app.log");
  writeFileSync(file, APP_LOG);
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "log-tail");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-log-tail",
        packageId: "log-tail",
        value: { contextLines: 1, pollMs: 200 },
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
  const press = async (id) =>
    viewAction(client, await until(`the ${id} button`, () => findAction(client, "tail", id)), {
      kind: "press",
    });
  const refresh = () => press(/^refresh$/u);

  await sendMessage(client, "please read the app log");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "tail.read returned the error lines, the JSON line pretty-printed, the password hidden",
    result(/ERROR db connection refused/u) &&
      result(/ERROR charge failed {2}order=17/u) &&
      result(/password=\[redacted\]/u) &&
      !result(/hunter2-secret/u),
  );
  shot("log-tail-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "tail", "logs/app.log");
  await until("the panel", async () => (await view(client)).includes("Following"));
  const first = await view(client);
  check(
    "/tail shows the lines with their levels, the level toggles and the pause control",
    first.includes('"kind":"table"') &&
      first.includes("charge failed") &&
      first.includes("level:error") &&
      first.includes('"nodeId":"pause"') &&
      first.includes("Following app.log as t1"),
  );
  shot("log-tail-2-panel.png");

  appendFileSync(file, "2026-11-28T10:09:00Z ERROR disk full\n");
  await sleep(600);
  await refresh();
  await until("the new line", async () => (await view(client)).includes("disk full"));
  check("a line appended to the file shows after Refresh", true);

  await press(/^pause$/u);
  appendFileSync(file, "2026-11-28T10:10:00Z ERROR while paused\n");
  await sleep(600);
  await refresh();
  check(
    "Pause keeps the new line out of the view and counts it",
    !(await view(client)).includes("while paused") &&
      (await view(client)).includes("Paused · 1 new"),
  );
  await press(/^resume$/u);
  await until("the paused line", async () => (await view(client)).includes("while paused"));
  check("Resume shows the line that arrived while paused", true);

  await press(/^level:error$/u);
  await until("the level to be off", async () => !(await view(client)).includes("disk full"));
  check(
    "the error level button hides the error lines",
    (await view(client)).includes("slow request"),
  );
  shot("log-tail-3-levels.png");
  await press(/^level:error$/u);

  await pluginCommand(client, "tail", "filter charge");
  await until("the filter", async () => !(await view(client)).includes("slow request"));
  check(
    "/tail filter keeps only the lines with the text",
    (await view(client)).includes("charge failed"),
  );
  await pluginCommand(client, "tail", "filter");

  await press(/^pick:5$/u);
  await until("the line's detail", async () =>
    (await view(client)).includes("client:insert:payload:ask"),
  );
  const detail = await view(client);
  check(
    "the picked line shows its surrounding lines and the ask button's payload holds them",
    detail.includes('"nodeId":"payload:ask"') &&
      detail.includes("Investigate this error from app.log (line 5)") &&
      detail.includes("cache warm"),
  );
  shot("log-tail-4-detail.png", { rows: 90 });
  await press(/^mark:5$/u);
  await until("the bookmark", async () => (await view(client)).includes("1 bookmarked"));
  check("Bookmark marks the line", (await view(client)).includes("Remove bookmark"));

  renameSync(file, `${file}.1`);
  writeFileSync(file, "2026-11-28T11:00:00Z INFO rotated: first line of the new file\n");
  await until("the rotated file's line", async () => {
    await refresh();
    return (await view(client)).includes("rotated: first line of the new file");
  });
  check("after the file was rotated the new file is followed from its start", true);
  await sendMessage(client, "please read the running tail");
  const after = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "tail.read without a source reads the running tail",
    after.some((entry) => /\[\d+\] 2026-11-28T11:00:00Z INFO rotated/u.test(entry.content)),
  );
  shot("log-tail-5-rotated.png");
}
