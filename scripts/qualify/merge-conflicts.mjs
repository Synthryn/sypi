// merge-conflicts end to end on the real runtime with a real repository whose merge stopped on conflicts
// in two files: the model lists them, a partial resolution is refused, the model resolves one file only
// through the host's approved write; /conflicts lists the files, marks one resolved (git add), shows
// the other side by side, takes a side, applies typed text and stages it. Captured at desktop and phone
// sizes, dark and Paper.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
  SIZES,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

export const scripts = {
  "list the conflicts": {
    steps: [{ tool: "conflicts_list", args: {} }],
    final: "Two files are in conflict.",
  },
  "resolve app halfway": {
    steps: [
      {
        tool: "conflicts_resolve",
        args: { path: "app.ts", resolutions: [{ hunk: 1, choice: "ours" }] },
      },
    ],
    final: "That was refused.",
  },
  "resolve the notes": {
    steps: [
      {
        tool: "conflicts_resolve",
        args: { path: "notes.md", resolutions: [{ hunk: 1, choice: "both" }] },
      },
    ],
    final: "The notes are resolved.",
  },
};

const APP = {
  base: "import { a } from './a';\nexport const retries = 3;\nexport const mode = 'safe';\nexport const log = true;\nexport const cache = 10;\nexport const queue = 4;\nexport const name = 'app';\nexport const host = 'localhost';\nexport const port = 80;\n",
  main: "import { a } from './a';\nexport const retries = 5;\nexport const mode = 'safe';\nexport const log = true;\nexport const cache = 10;\nexport const queue = 4;\nexport const name = 'app';\nexport const host = 'prod.local';\nexport const port = 80;\n",
  side: "import { a } from './a';\nexport const retries = 8;\nexport const mode = 'safe';\nexport const log = true;\nexport const cache = 10;\nexport const queue = 4;\nexport const name = 'app';\nexport const host = 'staging.local';\nexport const port = 80;\n",
};
const NOTES = {
  base: "# Notes\n\nShip on Friday.\n\nOwner: Ada\n",
  main: "# Notes\n\nShip on Thursday.\n\nOwner: Ada\n",
  side: "# Notes\n\nShip on Monday.\n\nOwner: Ada\n",
};

/** The newest /conflicts panel as its node tree. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "conflicts",
  );
  return views.at(-1)?.delivery.view.root ?? { children: [] };
}
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
const find = async (client, id) => walk(await panel(client)).find((node) => node.nodeId === id);
const press = async (client, pattern) =>
  viewAction(
    client,
    await until(`the ${pattern} button`, () => findAction(client, "conflicts", pattern)),
    { kind: "press" },
  );

export async function mergeConflicts({ run, out, model, log }) {
  const git = (args) => {
    const ran = spawnSync("git", args, {
      cwd: run.workspace,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: run.workspace,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_AUTHOR_NAME: "ada",
        GIT_AUTHOR_EMAIL: "ada@example.test",
        GIT_COMMITTER_NAME: "ada",
        GIT_COMMITTER_EMAIL: "ada@example.test",
      },
    });
    return { status: ran.status, out: ran.stdout.trim() };
  };
  const commit = (which, message) => {
    writeFileSync(join(run.workspace, "app.ts"), APP[which]);
    writeFileSync(join(run.workspace, "notes.md"), NOTES[which]);
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message]);
  };
  git(["init", "-q", "-b", "main"]);
  commit("base", "Add app and notes");
  git(["switch", "-q", "-c", "release"]);
  commit("side", "Release values");
  git(["switch", "-q", "main"]);
  commit("main", "Main values");
  check("the merge stopped on conflicts", git(["merge", "release"]).status !== 0);
  const file = (name) => readFileSync(join(run.workspace, name), "utf8");
  const status = () => git(["status", "--porcelain"]).out;

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "merge-conflicts");
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));
  // Each state is captured at desktop and phone size, dark and Paper (the theme is a client setting read at launch).
  const settings = join(run.home, "config", "settings.toml");
  const base = readFileSync(settings, "utf8");
  const shots = (name) => {
    for (const theme of ["dark", "paper"]) {
      writeFileSync(settings, theme === "dark" ? base : `${base}[theme]\nid = "paper"\n`);
      for (const size of ["150x44", "45x60"])
        log(
          capture(run, join(out, `merge-conflicts-${name}-${theme}-${size}.png`), {
            settle: 4,
            ...SIZES[size],
          }),
        );
    }
    writeFileSync(settings, base);
  };

  await sendMessage(client, "please list the conflicts");
  const listed = (await results())[0] ?? "";
  check(
    "conflicts_list names both files with their state and conflict counts",
    listed.includes("app.ts") && listed.includes("notes.md") && listed.includes("both modified"),
  );

  const writes = () => client.approvals.filter((line) => line.includes("workspace.write")).length;
  const asked = writes();
  await sendMessage(client, "please resolve app halfway");
  check(
    "a partial resolution is refused: nothing written, no file-write approval asked",
    (await results()).some((text) => text.includes("still have conflict markers")) &&
      file("app.ts").includes("<<<<<<<") &&
      writes() === asked,
  );

  await sendMessage(client, "please resolve the notes");
  check(
    "the model's resolution wrote both sides after the host's write approval",
    file("notes.md") === "# Notes\n\nShip on Thursday.\nShip on Monday.\n\nOwner: Ada\n" &&
      client.approvals.some(
        (line) => line.startsWith("allowed") && line.includes("workspace.write"),
      ),
  );
  check("the tool did not stage anything", status().includes("UU notes.md"));

  await pluginCommand(client, "conflicts", "");
  const text = (await find(client, "status"))?.text ?? "";
  check("/conflicts lists both files", text.includes("2 files in conflict"));
  shots("1-list");

  await press(client, /^stage:notes\.md$/u);
  await until("notes.md staged", async () => status().includes("M  notes.md"));
  check("Mark resolved ran git add on the resolved file", true);

  await press(client, /^open:app\.ts$/u);
  const table = await until("the side-by-side table", () => find(client, "sides"));
  check(
    "the open conflict is two columns with the branch labels and one row per line",
    table.columns.map((column) => column.label).join("|") === "Ours · HEAD|Theirs · release" &&
      table.rows[0]?.join("|") === "export const retries = 5;|export const retries = 8;",
  );
  shots("2-conflict");

  await press(client, /^take:theirs$/u);
  await until("the first conflict resolved", async () => file("app.ts").includes("retries = 8;"));
  await until("the second conflict shown", async () =>
    ((await find(client, "where"))?.text ?? "").includes("conflict 1 of 1"),
  );
  const edit = await find(client, "edit");
  check(
    "the edit box is filled with both sides",
    edit?.value === "export const host = 'prod.local';\nexport const host = 'staging.local';",
  );
  await viewAction(
    client,
    await until("the edit box", () => findAction(client, "conflicts", /^edit$/u)),
    {
      kind: "input",
      text: "export const host = 'example.test';",
    },
  );
  await press(client, /^edit-apply$/u);
  await until("the typed text written", async () => file("app.ts").includes("example.test"));
  check(
    "only the two conflicts changed and the file has no markers left",
    file("app.ts") === APP.side.replace("staging.local", "example.test"),
  );
  await until("the stage button", () => find(client, "stage"));
  await press(client, /^stage$/u);
  await until("app.ts staged", async () => status() === "M  app.ts\nM  notes.md");
  check(
    "nothing is left in conflict",
    ((await find(client, "status"))?.text ?? "").startsWith("No conflicts"),
  );

  stop();
}
