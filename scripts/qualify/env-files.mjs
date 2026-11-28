// env-files end to end on the real runtime: /env draws a table per file with the findings, a secret
// committed to git is flagged without its value ever reaching the screen or the model, the model checks
// the files with env.check (names only), and the panel's Add missing keys button writes the keys a file
// lacks, with empty values, through an approved diff.
import { execFileSync } from "node:child_process";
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
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

// A random-looking value that must never be shown anywhere.
const SECRET = ["Zq8vN3rT6yU1", "wE4xK9pL2mB7"].join("");
const FILES = {
  ".env.example": "DATABASE_URL=\nAPI_TOKEN=\nSESSION_SECRET=\nPORT=3000\n",
  ".env": `DATABASE_URL=postgres://localhost/app\nSESSION_SECRET=${SECRET}\nSTALE=1\n`,
};

export const scripts = {
  "list the env file findings": {
    steps: [{ tool: "env.check", args: { kind: "issues" } }],
    final: "Those are the env findings.",
  },
};

/** The newest /env panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "env-files",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function envFiles({ run, out, model, log }) {
  const workspace = run.workspace;
  for (const [path, text] of Object.entries(FILES)) writeFileSync(join(workspace, path), text);
  execFileSync("git", ["init", "-q"], { cwd: workspace });
  execFileSync("git", ["add", "-f", ".env"], { cwd: workspace });
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "env-files");
  await sleep(1500);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 20,
        ...options,
      }),
    );
  const stop = autoApprove(client);

  await pluginCommand(client, "env", "");
  const drawn = await panel(client);
  check(
    "/env draws a table with the missing key and the committed secret",
    drawn.includes('"kind":"table"') &&
      drawn.includes("API_TOKEN") &&
      drawn.includes("secret: secret-named key with a random-looking value in a tracked file") &&
      drawn.includes("STALE"),
  );
  check("the secret's value is nowhere in the panel", !drawn.includes(SECRET));
  shot("env-files-1-panel.png");

  await sendMessage(client, "please list the env file findings");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "env.check named the findings and never a value",
    tools.some(
      (entry) => /API_TOKEN/u.test(entry.content) && /SESSION_SECRET/u.test(entry.content),
    ) && tools.every((entry) => !entry.content.includes(SECRET)),
  );

  await viewAction(
    client,
    await until("the sync button", () => findAction(client, "env-files", /^sync:\.env$/u)),
    { kind: "press" },
  );
  await until("the keys written", () =>
    /API_TOKEN=/u.test(readFileSync(join(workspace, ".env"), "utf8")) ? true : undefined,
  );
  const written = readFileSync(join(workspace, ".env"), "utf8");
  check(
    "Add missing keys appended the template's keys with empty values and kept the rest",
    written.includes(`SESSION_SECRET=${SECRET}`) &&
      /^API_TOKEN=$/mu.test(written) &&
      /^PORT=$/mu.test(written),
  );
  await until("the panel no longer lists missing keys", async () => {
    const text = await panel(client);
    return !text.includes("missing") && text.includes("empty");
  });
  shot("env-files-2-synced.png");
  stop();
}
