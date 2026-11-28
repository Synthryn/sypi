// task-runner end to end: a project with a Makefile and package.json scripts, a favourite, then the
// model lists the tasks, runs one, runs a failing one and starts a slow one in the background and
// reads its output; /tasks shows the groups, a task started with its Run button and the last output.
import { join } from "node:path";
import { writeFileSync } from "node:fs";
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

const MAKEFILE = [
  "## Compile the project",
  "build:",
  "\t@echo compiling; sleep 0.5; echo 'compiled 12 files'",
  "## Typecheck (fails on purpose)",
  "check:",
  "\t@echo 'error: type mismatch' >&2; exit 3",
  "slow:",
  "\t@sleep 3; echo 'slow done'",
  "",
].join("\n");
const PACKAGE = JSON.stringify({ scripts: { dev: "vite", lint: "oxlint" } });

export const scripts = {
  "list the tasks": { steps: [{ tool: "tasks.list", args: {} }], final: "Those are the tasks." },
  "build it": {
    steps: [{ tool: "tasks.run", args: { name: "make:build" } }],
    final: "The build finished.",
  },
  "run the check": {
    steps: [{ tool: "tasks.run", args: { name: "make:check" } }],
    final: "The check failed.",
  },
  "start the slow task": {
    steps: [{ tool: "tasks.run", args: { name: "make:slow", background: true } }],
    final: "Started it in the background.",
  },
  "read the slow task": {
    steps: [{ tool: "tasks.output", args: { job: "t3", waitSeconds: 10 } }],
    final: "It is done.",
  },
};

/** The newest /tasks panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "tasks",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function taskRunner({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "task-runner");
  writeFileSync(join(run.workspace, "Makefile"), MAKEFILE);
  writeFileSync(join(run.workspace, "package.json"), PACKAGE);
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-task-runner",
        packageId: "task-runner",
        value: { favorites: ["build"], waitSeconds: 5 },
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

  await sendMessage(client, "please list the tasks");
  await sendMessage(client, "please build it");
  await sendMessage(client, "please run the check");
  await sendMessage(client, "please start the slow task");
  await sendMessage(client, "please read the slow task");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "tasks.list returned the make and package.json tasks",
    result(/make:build/u) && result(/package\.json:lint/u),
  );
  check(
    "the build ran and exited 0 with its output",
    result(/compiled 12 files/u) && result(/"exitCode":0/u),
  );
  check(
    "the failing check came back as a result with make's exit code 2",
    result(/"exitCode":2/u) && result(/type mismatch/u),
  );
  check(
    "the slow task was left running, then read when it finished",
    result(/"status":"running"/u) && result(/slow done/u),
  );
  shot("task-runner-1-transcript.png", { rows: 80 });

  await pluginCommand(client, "tasks", "");
  const listed = await panel(client);
  check(
    "/tasks groups the tasks with the favourite first and shows the last exits",
    listed.includes("Favorites (1)") &&
      listed.includes("make (") &&
      listed.includes("package.json (2)") &&
      listed.includes("exit 2"),
  );
  shot("task-runner-2-panel.png");

  await viewAction(
    client,
    await until("the Run build button", () => findAction(client, "tasks", /^run:make:build$/u)),
    { kind: "press" },
  );
  await until("the started notice", async () =>
    (await panel(client)).includes("Started build (t4)"),
  );
  await sleep(1500);
  await viewAction(
    client,
    await until("Refresh", () => findAction(client, "tasks", /^refresh$/u)),
    { kind: "press" },
  );
  await until("the finished run", async () => (await panel(client)).includes("compiled 12 files"));
  shot("task-runner-3-after-run.png");
  stop();
}
