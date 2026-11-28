// init end to end: /init scans a small project that already has an instructions file, the child
// role (bound to the profile model) refines the draft, the panel shows it as a diff with Save / Edit /
// Cancel, an edit is typed, and Save writes the file. Nothing is written before Save.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sleep,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const DRAFT = [
  "# demo-app: instructions",
  "",
  "## Commands",
  "",
  "- build: `pnpm run build`",
  "- test: `pnpm run test`",
  "",
  "## Project layout",
  "",
  "- `src/` — application sources",
  "",
].join("\n");

/** What the scripted model answers: the child role's task is recognised by its opening line. */
export const scripts = {
  "Write the instructions file a coding agent reads": { steps: [{ text: DRAFT }] },
};

/** The newest /init panel as one string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "init",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function initScenario({ run, out, model, log }) {
  const workspace = run.workspace;
  mkdirSync(join(workspace, "src"), { recursive: true });
  writeFileSync(
    join(workspace, "package.json"),
    JSON.stringify({ name: "demo-app", scripts: { build: "tsc", test: "vitest run" } }),
  );
  writeFileSync(join(workspace, "pnpm-lock.yaml"), "lockfileVersion: 9\n");
  writeFileSync(
    join(workspace, "AGENTS.md"),
    "# demo-app\n\n## Commands\n\n- build: `make old`\n\n## Rules\n\nKeep changes small.\n",
  );
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "init");
  await sleep(1500);
  const shot = (name, options) => log(capture(run, join(out, name), options));

  await pluginCommand(client, "init", "");
  await until("the diff preview", async () =>
    (await panel(client)).includes("Changes to AGENTS.md"),
  );
  shot("init-1-preview.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  const before = readFileSync(join(workspace, "AGENTS.md"), "utf8");
  const text = await panel(client);
  check(
    "the preview shows the model's draft as a diff with the old command removed",
    text.includes("+ - test: `pnpm run test`") && text.includes("- - build: `make old`"),
  );
  check("nothing was written before Save", before.includes("make old"));

  const edit = await findAction(client, "init", /^edit$/u);
  await viewAction(client, edit, { kind: "press" });
  await until("the edit field", async () => (await panel(client)).includes("Review changes"));
  const field = await findAction(client, "init", /^draft$/u);
  await viewAction(client, field, {
    kind: "input",
    text: `${DRAFT}\n## Rules\n\nKeep changes small.\n`,
  });
  shot("init-2-edit.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  const review = await findAction(client, "init", /^review$/u);
  await viewAction(client, review, { kind: "press" });
  await until("the review", async () => (await panel(client)).includes("Keep changes small"));
  const save = await findAction(client, "init", /^save$/u);
  await viewAction(client, save, { kind: "press" });
  await until("the file to be saved", async () =>
    (await panel(client)).includes("Saved AGENTS.md"),
  );
  shot("init-3-saved.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  const saved = readFileSync(join(workspace, "AGENTS.md"), "utf8");
  check(
    "Save wrote the edited draft",
    saved.includes("pnpm run test") &&
      saved.includes("Keep changes small") &&
      !saved.includes("make old"),
  );
}
