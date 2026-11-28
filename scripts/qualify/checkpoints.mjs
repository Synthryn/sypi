// Checkpoints end to end on the real runtime: two scripted turns edit and create files, /rewind lists
// them with diffs, a turn is restored, a file the user changed meanwhile holds the restore until
// "Overwrite anyway", and /undo and /redo move the last turn back and forth.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const BEFORE = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n";
const AFTER = `${BEFORE}\nexport function farewell(name: string): string {\n  return \`Goodbye, \${name}!\`;\n}\n`;
const revision = `sha256:${createHash("sha256").update(BEFORE).digest("hex")}`;

export const scripts = {
  "add a farewell": {
    steps: [
      { tool: "edit", args: { path: "greet.ts", expectedRevision: revision, replacement: AFTER } },
    ],
    final: "Added farewell.",
  },
  "write the notes": {
    steps: [
      {
        tool: "write",
        args: {
          path: "NOTES.md",
          mode: "create",
          expectedRevision: "target-absent",
          content: "# Notes\n\n- farewell added\n",
        },
      },
    ],
    final: "Wrote the notes.",
  },
};

/** The newest /rewind panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "checkpoints",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function checkpoints({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "checkpoints");
  await sleep(1500);
  const file = (name) => join(run.workspace, name);
  writeFileSync(file("greet.ts"), BEFORE);
  const shot = (name, options) => log(capture(run, join(out, name), options));
  const stop = autoApprove(client);
  await sendMessage(client, "add a farewell please");
  await sendMessage(client, "write the notes please");

  await pluginCommand(client, "rewind", "");
  const listed = await panel(client);
  check(
    "/rewind lists both turns with their files and diffs",
    listed.includes("#2") &&
      listed.includes("#1") &&
      listed.includes("greet.ts") &&
      listed.includes("NOTES.md") &&
      listed.includes("+export function farewell"),
  );
  shot("checkpoints-1-rewind.png", { settle: 3, rows: 50, cellsOnly: true });

  // A file the user changed since the agent left it holds the restore.
  writeFileSync(file("NOTES.md"), "# Mine\n");
  await viewAction(
    client,
    await until("Restore this turn", () => findAction(client, "checkpoints", /^u:2$/u)),
    {
      kind: "press",
    },
  );
  await until("the conflict to be listed", async () =>
    (await panel(client)).includes("Overwrite anyway"),
  );
  check(
    "nothing was written while the file differs",
    readFileSync(file("NOTES.md"), "utf8") === "# Mine\n",
  );
  shot("checkpoints-2-conflict.png", { settle: 3, rows: 50, cellsOnly: true });
  await viewAction(
    client,
    await until("Overwrite anyway", () => findAction(client, "checkpoints", /^force$/u)),
    {
      kind: "press",
    },
  );
  await until("the file to go", async () => !existsSync(file("NOTES.md")));

  // /undo reverts the turn before it; /redo brings back the newest reverted turn.
  await pluginCommand(client, "undo", "");
  await until(
    "greet.ts to be restored",
    async () => readFileSync(file("greet.ts"), "utf8") === BEFORE,
  );
  await pluginCommand(client, "redo", "");
  await until(
    "greet.ts to be redone",
    async () => readFileSync(file("greet.ts"), "utf8") === AFTER,
  );
  check("redo did not touch the turn left reverted", !existsSync(file("NOTES.md")));
  shot("checkpoints-3-after-redo.png", { settle: 3, rows: 50, cellsOnly: true });
  stop();
}
