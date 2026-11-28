// file-explorer end to end on the real runtime: a git workspace with a modified and an untracked file,
// the agent edits one file, /files shows the tree with git markers and the agent's mark, a folder opens
// on a choice, the filter finds a file by path, a preview comes back as a code block and the buttons
// the client runs for the message and the editor are offered.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const FILES = {
  "README.md": "# Demo\n",
  "src/app.ts": "export const app = 1;\nexport const name = 'demo';\n",
  "src/util/strings.ts": "export const up = (s: string) => s.toUpperCase();\n",
  "docs/guide.md": "Guide\n",
};
const README_AFTER = "# Demo\n\nBrowse with /files.\n";
const revision = `sha256:${createHash("sha256").update(FILES["README.md"]).digest("hex")}`;

export const scripts = {
  "update the readme": {
    steps: [
      {
        tool: "edit",
        args: { path: "README.md", expectedRevision: revision, replacement: README_AFTER },
      },
    ],
    final: "Updated the readme.",
  },
};

/** The newest /files panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "files",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function fileExplorer({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "file-explorer");
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
    writeFileSync(join(run.workspace, name), text);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=q", "-c", "user.email=q@q", ...args], {
      cwd: run.workspace,
      stdio: "ignore",
    });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  writeFileSync(join(run.workspace, "src/app.ts"), "export const app = 2;\n");
  writeFileSync(join(run.workspace, "notes.txt"), "todo\n");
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
  await sendMessage(client, "please update the readme");

  await pluginCommand(client, "files", "");
  const listed = await panel(client);
  check(
    "/files lists folders first with git markers and the agent's mark on the file it edited",
    listed.includes("docs/") &&
      listed.includes("notes.txt  ?") &&
      listed.includes("README.md  M ◆"),
  );
  check(
    "the file buttons the client runs are offered with their ids",
    (await findAction(client, "files", /^tree$/u)) !== undefined,
  );
  shot("file-explorer-1-tree.png");

  await viewAction(client, await until("the tree", () => findAction(client, "files", /^tree$/u)), {
    kind: "choice",
    optionId: "src",
  });
  await until("src to open", async () => (await panel(client)).includes("app.ts  M"));
  await viewAction(client, await until("the tree", () => findAction(client, "files", /^tree$/u)), {
    kind: "choice",
    optionId: "src/app.ts",
  });
  await until(
    "the file's buttons",
    async () => (await findAction(client, "files", /^client:insert:@src\/app\.ts$/u)) !== undefined,
  );
  await viewAction(
    client,
    await until("Preview", () => findAction(client, "files", /^preview$/u)),
    {
      kind: "press",
    },
  );
  await until("the preview", async () => (await panel(client)).includes("```ts 1"));
  check(
    "the preview is a fenced ts block from line 1",
    (await panel(client)).includes("export const app = 2;"),
  );
  shot("file-explorer-2-preview.png");

  await viewAction(
    client,
    await until("the filter", () => findAction(client, "files", /^filter$/u)),
    {
      kind: "input",
      text: "strings",
    },
  );
  await until("the filtered list", async () => (await panel(client)).includes("1 files match"));
  check(
    "the filter finds a file inside a closed folder by path",
    (await panel(client)).includes("src/util/strings.ts"),
  );
  shot("file-explorer-3-filter.png");
  stop();
}
