// Revert end to end: the revert command undoes one change in a workspace file through the host's
// file write, which asks for approval first; a file that changed since the edit is refused and
// nothing is written. The package has no model and no view, so the command is invoked directly.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  installPlugin,
  sendMessage,
  sleep,
  until,
  useFakeModel,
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
};

let serial = 0;
async function revert({ plugins, profileId }, argument) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const record = snapshot.records.find(
    (entry) => entry.descriptor.kind === "command" && entry.descriptor.name === "revert-hunk",
  );
  if (record === undefined) throw new Error("the plugin declares no /revert-hunk command");
  await plugins.invokePluginCommand({
    attachmentId: "qualify",
    command: { registrationId: record.registrationId, expectedRevision: record.revision },
    profileId,
    expectedConfigRevision: snapshot.configRevision,
    submissionId: `qualify-revert-${++serial}`,
    arguments: { text: JSON.stringify(argument) },
  });
}

export async function revertScenario({ run, out, model, log }) {
  const file = join(run.workspace, "app.ts");
  writeFileSync(file, "one\nNEW\nthree\nfour\n");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "revert");
  await sleep(1500);

  await revert(client, { path: "app.ts", now: "one\nNEW\nthree", was: "one\nOLD\nthree" });
  await until("the file to be reverted", () => readFileSync(file, "utf8").includes("OLD"));
  check(
    "the change was undone and nothing else in the file moved",
    readFileSync(file, "utf8") === "one\nOLD\nthree\nfour\n",
  );
  check(
    "the write asked for approval first",
    client.approvals.some((line) => line.startsWith("seen") && line.includes("workspace.write")),
  );
  log(client.approvals.join(" | "));

  const asked = client.approvals.length;
  writeFileSync(file, "one\nEDITED\nthree\nfour\n");
  await revert(client, { path: "app.ts", now: "one\nNEW\nthree", was: "one\nOLD\nthree" });
  await sleep(3000);
  check(
    "a file that changed since the edit is refused: nothing written, no approval asked",
    readFileSync(file, "utf8") === "one\nEDITED\nthree\nfour\n" &&
      client.approvals.length === asked,
  );

  // The page itself, on a real edit: Revert asks the runtime for the write and the file goes back.
  const greet = join(run.workspace, "greet.ts");
  writeFileSync(greet, BEFORE);
  const stop = autoApprove(client);
  await sendMessage(client, "add a farewell please");
  check("the model's edit landed", readFileSync(greet, "utf8") === AFTER);
  log(
    capture(run, join(out, "revert-1-page.png"), {
      keys: ["/changes", "\r", "r"],
      settle: 4,
      cols: 150,
      rows: 44,
      cellsOnly: true,
    }),
  );
  await until("the change to be reverted", () => readFileSync(greet, "utf8") === BEFORE);
  check(
    "Revert on the page wrote the old text back after approval",
    client.approvals.some((line) => line.startsWith("allowed") && line.includes("greet.ts")),
  );
  stop();
}
