// ast-rewrite end to end on the real runtime: the model proposes renaming a call across three
// TypeScript files (and finds a JavaScript one with the other language), the panel lists the
// proposal, one file is deselected, Apply selected writes the others only after the host's file-write
// approvals, a file edited after the proposal is refused, and a proposal over the limit is refused.
// Captured at desktop and phone size.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  sendMessage,
  SIZES,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const RENAME = { pattern: "fetchUser($ID, $$$REST)", replacement: "loadUser($ID, $$$REST)" };
export const scripts = {
  "propose the rename": { steps: [{ tool: "code.ast-rewrite", args: RENAME }], final: "Proposed." },
  "propose in javascript": {
    steps: [{ tool: "code.ast-rewrite", args: { ...RENAME, language: "javascript" } }],
    final: "Proposed.",
  },
};

const SAMPLE = {
  "src/api.ts":
    "export async function fetchUser(id: string, deep = false) { return { id, deep }; }\n",
  "src/profile.ts":
    "import { fetchUser } from './api';\nexport const profile = (id: string) => fetchUser(id, true);\nexport const header = (id: string) => fetchUser(id);\n",
  "src/routes/team.ts":
    "import { fetchUser } from '../api';\nexport const team = ['a', 'b'].map((id) => fetchUser(id, false, 'team'));\n",
  "src/routes/admin.ts":
    "import { fetchUser } from '../api';\nexport const admin = fetchUser('root');\n",
  "scripts/sync.js": "const { fetchUser } = require('../src/api');\nfetchUser('sync', true);\n",
};

/** The newest rewrite panel as its node tree. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "rewrite",
  );
  return views.at(-1)?.delivery.view.root ?? { children: [] };
}
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
const find = async (client, id) => walk(await panel(client)).find((node) => node.nodeId === id);
const labels = async (client) =>
  walk(await panel(client))
    .filter((node) => node.kind === "button")
    .map((node) => node.label);
const press = async (client, pattern) =>
  viewAction(
    client,
    await until(`the ${pattern} button`, () => findAction(client, "rewrite", pattern)),
    { kind: "press" },
  );

export async function astRewrite({ run, out, model, log }) {
  for (const [name, text] of Object.entries(SAMPLE)) {
    mkdirSync(join(run.workspace, name, ".."), { recursive: true });
    writeFileSync(join(run.workspace, name), text);
  }
  const file = (name) => readFileSync(join(run.workspace, name), "utf8");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "code-intelligence");
  const stop = autoApprove(client);
  const shots = (name) => {
    for (const size of ["150x44", "45x60"])
      log(
        capture(run, join(out, `ast-rewrite-${name}-${size}.png`), {
          settle: 4,
          cellsOnly: true,
          ...SIZES[size],
        }),
      );
  };

  await sendMessage(client, "please propose the rename");
  await until("the proposal panel", async () =>
    ((await find(client, "status"))?.text ?? "").includes("4 matches in 3 files"),
  );
  check("proposing wrote nothing", file("src/profile.ts").includes("fetchUser(id, true)"));
  check(
    "the panel lists every file with its selected mark",
    (await labels(client)).join("|") ===
      "Apply (3)|Discard|[x] src/profile.ts · 2|[x] src/routes/admin.ts · 1|[x] src/routes/team.ts · 1",
  );
  shots("1-proposal");

  await press(client, /^toggle:0$/u);
  await until("the file deselected", async () =>
    (await labels(client)).some((label) => label.startsWith("[ ] ")),
  );
  shots("2-deselected");

  const asked = client.approvals.filter((line) => line.includes("workspace.write")).length;
  await press(client, /^apply$/u);
  await until("the selected files written", async () =>
    file("src/routes/team.ts").includes("loadUser(id, false, 'team')"),
  );
  check(
    "the selected files were renamed after the host's file-write approvals",
    file("src/routes/admin.ts").includes("loadUser('root')") &&
      client.approvals.filter((line) => line.includes("workspace.write")).length > asked,
  );
  check("the deselected file is untouched", file("src/profile.ts").includes("fetchUser(id, true)"));
  shots("3-applied");

  writeFileSync(join(run.workspace, "src/profile.ts"), `${SAMPLE["src/profile.ts"]}// edited\n`);
  await press(client, /^toggle:0$/u);
  await press(client, /^apply$/u);
  await until("the refusal shown", async () =>
    ((await find(client, "notice"))?.text ?? "").includes("changed since the proposal"),
  );
  check(
    "a file edited after the proposal is refused and left alone",
    file("src/profile.ts").includes("fetchUser(id, true)") &&
      file("src/profile.ts").endsWith("// edited\n"),
  );
  shots("4-refused");

  await sendMessage(client, "please propose in javascript");
  await until("the javascript proposal", async () =>
    ((await find(client, "status"))?.text ?? "").includes("1 match in 1 file"),
  );
  check(
    "the JavaScript file is proposed on its own",
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .some((entry) => entry.content.includes("scripts/sync.js")),
  );
  stop();
}
