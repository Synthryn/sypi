// A whole-file `edit` (path, expectedRevision, replacement) on the real runtime and a scripted model:
// the saved transcript keeps the change as a diff, and the approval dock shows that diff before it is allowed.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  ROOT,
  startMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const BEFORE = "export function greet(name: string): string {\n  return `Hello, ${name}!`;\n}\n";
const AFTER = `${BEFORE}\n/** Returns a farewell for the given name. */\nexport function farewell(name: string): string {\n  return \`Goodbye, \${name}!\`;\n}\n`;
const revision = `sha256:${createHash("sha256").update(BEFORE).digest("hex")}`;

export const scripts = {
  "add a farewell": {
    steps: [
      { tool: "read", args: { path: "greet.ts" } },
      { tool: "edit", args: { path: "greet.ts", expectedRevision: revision, replacement: AFTER } },
    ],
    final: "Added farewell.",
  },
};

export async function editCard({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  writeFileSync(join(run.workspace, "greet.ts"), BEFORE);
  const shot = (name, options) =>
    log(
      capture(run, join(out, name), {
        settle: 4,
        cols: 150,
        rows: 44,
        cellsOnly: true,
        ...options,
      }),
    );

  const { ended } = await startMessage(client, "add a farewell please");
  await sleep(4000);
  if (process.env.HOLD === undefined) shot("approval.png");
  // HOLD=<seconds>: keep the approval waiting and write a launch script, to look at it in a real terminal.
  if (process.env.HOLD !== undefined) {
    const lines = Object.entries({
      SYPI_HOME: run.env.SYPI_HOME,
      SYPI_CREDENTIAL_STORE: "file",
      XDG_STATE_HOME: join(run.home, "xdg"),
      PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    }).map(([key, value]) => `export ${key}=${value}`);
    writeFileSync(
      join(out, "launch.sh"),
      `#!/bin/sh\nunset NO_COLOR CI FORCE_COLOR\ncd ${run.workspace}\n${lines.join("\n")}\nexec ${process.execPath} ${join(ROOT, "scripts/start.mjs")}\n`,
      { mode: 0o755 },
    );
    await sleep(Number(process.env.HOLD) * 1000);
  }
  const stop = autoApprove(client);
  await Promise.race([ended, sleep(60000)]);
  stop();
  const rows = await transcript(client);
  const edit = rows.find((row) => row.kind === "tool" && row.tool === "edit");
  console.log(JSON.stringify(edit, null, 1));
  check("the edit row carries the diff", edit?.input?.includes("farewell") === true);
  shot("card.png");
}
