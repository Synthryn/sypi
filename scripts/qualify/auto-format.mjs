// auto-format end to end with a real formatter (the repo's own oxfmt, found as the project's local
// binary from its `.oxfmtrc.json`): the model edits a file untidily, the next model request carries the
// formatter's diff, the file on disk is tidy; then the model asks `format.run` for a file the user left
// untidy (the result card with its diff) and `/format` shows the panel with both runs.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  click,
  connect,
  installPlugin,
  pluginCommand,
  ROOT,
  sleep,
  startMessage,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const BEFORE = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n";
const UNTIDY = `${BEFORE}\nexport function farewell(name:string){\nreturn \`Goodbye, \${name}!\`\n}\nexport const names=["a","b","c"]\n`;
const revision = `sha256:${createHash("sha256").update(BEFORE).digest("hex")}`;

export const scripts = {
  "add a farewell": {
    steps: [
      { tool: "read", args: { path: "greet.ts" } },
      { tool: "edit", args: { path: "greet.ts", expectedRevision: revision, replacement: UNTIDY } },
    ],
    final: "Added farewell.",
  },
  "tidy the notes": { tool: "format.run", args: { paths: ["notes.ts"] } },
};

export async function autoFormat({ run, out, model, log, fakeModel }) {
  const { workspace } = run;
  writeFileSync(join(workspace, "greet.ts"), BEFORE);
  writeFileSync(join(workspace, ".oxfmtrc.json"), "{}\n");
  mkdirSync(join(workspace, "node_modules/.bin"), { recursive: true });
  symlinkSync(join(ROOT, "node_modules/.bin/oxfmt"), join(workspace, "node_modules/.bin/oxfmt"));
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "auto-format");
  await sleep(1500);
  const stop = autoApprove(client);
  const shot = (name, options) =>
    log(
      capture(run, join(out, name), {
        settle: 4,
        cols: 140,
        rows: 50,
        cellsOnly: true,
        ...options,
      }),
    );

  const { ended } = await startMessage(client, "add a farewell please");
  await Promise.race([ended, sleep(90000)]);
  const tidied = readFileSync(join(workspace, "greet.ts"), "utf8");
  check(
    "the file on disk is the formatter's version, not the model's",
    tidied !== UNTIDY && tidied.includes("farewell(name: string) {"),
  );
  writeFileSync(join(out, "model.log"), fakeModel.output());
  const notes = fakeModel
    .output()
    .split("\n")
    .filter((line) => line.startsWith("SYS "));
  check(
    "the request after the edit carried the formatter's diff",
    notes.some((line) => line.includes("greet.ts: reformatted by oxfmt")),
  );
  shot("format-1-edit.png");

  // The user leaves a file untidy; the model formats it on request.
  writeFileSync(join(workspace, "notes.ts"), 'export const todo = ["a","b"]\nexport const n=1\n');
  const second = await startMessage(client, "tidy the notes please");
  await Promise.race([second.ended, sleep(90000)]);
  const rows = await transcript(client);
  const card = rows.filter((row) => row.kind === "tool").at(-1);
  check(
    "format.run returned its card with the diff",
    /notes\.ts/u.test(card?.content ?? "") && /reformatted|\+/u.test(card?.content ?? ""),
  );
  check(
    "the notes file was rewritten",
    readFileSync(join(workspace, "notes.ts"), "utf8").includes('["a", "b"]'),
  );
  shot("format-2-card.png");
  // The card starts folded; a click on its header opens the table and the diff.
  shot("format-3-card-open.png", { rows: 60, keys: [click(17, 40)] });
  await pluginCommand(client, "format");
  await sleep(1500);
  shot("format-4-panel.png", { rows: 60 });
  stop();
}
