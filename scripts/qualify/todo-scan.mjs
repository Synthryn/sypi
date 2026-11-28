// The todo-scan plugin end to end on the real runtime: a git workspace with TODO/FIXME/HACK markers (one
// uncommitted), the model scans it (a table with age and author), the status segment counts the
// markers, /todos-code groups them by tag, a tag choice narrows them, a marker is opened in the
// editor and the agent-fix button is offered with its prepared prompt.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

const FILES = {
  "src/api.ts": "export const a = 1;\n// TODO: add pagination\n// FIXME: leaks the connection\n",
  "src/util.py": "# HACK: works around the parser\n# NOTE keep in sync with api.ts\n",
  "node_modules/dep/x.js": "// TODO never listed\n",
  ".gitignore": "node_modules\n",
};

export const scripts = {
  "scan the todos": { steps: [{ tool: "todos.scan", args: {} }], final: "Those are the markers." },
  "scan the fixmes": {
    steps: [{ tool: "todos.scan", args: { tag: "FIXME" } }],
    final: "One FIXME.",
  },
};

/** The newest delivery of a view as one JSON string. */
async function view({ plugins }, viewId) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId,
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function todoScan({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "todo-scan");
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
    writeFileSync(join(run.workspace, name), text);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Ada", "-c", "user.email=a@a", ...args], {
      cwd: run.workspace,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: "2025-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2025-01-01T00:00:00Z",
      },
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  // Tracked and modified: git blame reports its new line as uncommitted.
  writeFileSync(
    join(run.workspace, "src/api.ts"),
    `${FILES["src/api.ts"]}// FIXME: not committed yet\n`,
  );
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

  await sendMessage(client, "please scan the todos");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "todos.scan listed the markers with their place and author, not the gitignored ones",
    result(/src\/api\.ts:3/u) && result(/Ada/u) && !result(/never listed/u),
  );
  check("the uncommitted marker is flagged", result(/uncommitted/u));
  const status = await until("the status segment", async () => {
    const text = await view(client, "todo-scan-status");
    return text.includes("todos") ? text : undefined;
  });
  check("the status line counts the five markers", status.includes("todos 5"));
  shot("todo-scan-1-transcript.png", { rows: 80 });

  await pluginCommand(client, "todos-code", "");
  const listed = await view(client, "todo-scan");
  check(
    "/todos-code groups by tag with counts",
    listed.includes("TODO (1)") && listed.includes("FIXME (2)") && listed.includes("HACK (1)"),
  );
  check(
    "each marker has the agent-fix button with its prepared prompt",
    (await findAction(
      client,
      "todo-scan",
      /^client:insert:Fix the TODO in src\/api\.ts at line 2/u,
    )) !== undefined,
  );
  shot("todo-scan-2-panel.png");

  await viewAction(
    client,
    await until("the tag choice", () => findAction(client, "todo-scan", /^tag$/u)),
    {
      kind: "choice",
      optionId: "FIXME",
    },
  );
  await until("only FIXME", async () => !(await view(client, "todo-scan")).includes("group:HACK"));
  await viewAction(
    client,
    await until("Open", () => findAction(client, "todo-scan", /^open:src\/api\.ts:3$/u)),
    { kind: "press" },
  );
  await until("the open notice", async () =>
    (await view(client, "todo-scan")).includes("src/api.ts:3"),
  );
  shot("todo-scan-3-filtered.png");
  stop();
}
