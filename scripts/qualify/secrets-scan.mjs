// secrets-scan end to end on the real runtime: /secrets draws a table of planted credentials with masked
// values (the secret reaches neither the screen nor the model), the model scans with secrets.scan, the
// panel's false-positive button writes .sypi/secrets-allow.json through an approved diff, and with the
// settle guard on, a secret the model just wrote makes it keep working with a masked warning.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  startMessage,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

// Built from parts so nothing in the repository looks like a real credential.
const TOKEN = ["ghp", "_", "Xk9Lm2Qp7Rt4Vw8Zb3Nc6Hd1Jf5Ga0Ys7uEe"].join("");
const AWS = ["AKIA", "Q7XW3KP9MZ2L5RTB"].join("");
const WRITTEN = ["sk_live", "_", "4eC39HqLyjWDarjtT1zdp7dc"].join("");
const PIECES = [TOKEN, AWS, WRITTEN].flatMap((secret) => [
  secret,
  secret.slice(0, 8),
  secret.slice(-8),
]);
const git = (cwd, ...args) =>
  execFileSync(
    "git",
    ["-c", "user.email=q@example.com", "-c", "user.name=q", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdio: "ignore" },
  );

export const scripts = {
  "look for leaked secrets": {
    steps: [{ tool: "secrets.scan", args: {} }],
    final: "Those are the findings.",
  },
  "write the billing client": {
    steps: [
      {
        tool: "write",
        args: {
          path: "billing.ts",
          mode: "create",
          expectedRevision: "target-absent",
          content: `export const key = "${WRITTEN}";\n`,
        },
      },
      { text: "I wrote the billing client." },
    ],
    final: "I moved the key out of the code.",
  },
};

/** The newest /secrets panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "secrets",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function secretsScan({ run, out, model, log, fakeModel }) {
  const workspace = run.workspace;
  writeFileSync(
    join(workspace, "config.ts"),
    `export const t = "${TOKEN}";\nexport const aws = "${AWS}";\n`,
  );
  writeFileSync(join(workspace, "readme.md"), "# App\n");
  mkdirSync(join(workspace, ".sypi"));
  execFileSync("git", ["init", "-q"], { cwd: workspace });
  git(workspace, "add", "readme.md");
  git(workspace, "commit", "-q", "-m", "init");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "secrets-scan");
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

  await pluginCommand(client, "secrets", "");
  const drawn = await panel(client);
  check(
    "/secrets draws a table with both planted secrets, masked",
    drawn.includes('"kind":"table"') &&
      drawn.includes("config.ts:1") &&
      drawn.includes("config.ts:2") &&
      drawn.includes("AWS access key id ****** (20 chars)"),
  );
  check(
    "no part of a secret is in the panel",
    PIECES.every((piece) => !drawn.includes(piece)),
  );
  shot("secrets-scan-1-panel.png");

  await sendMessage(client, "please look for leaked secrets");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  check(
    "secrets.scan named the findings and never a value",
    tools.some(
      (entry) => /config\.ts/u.test(entry.content) && /github-token/u.test(entry.content),
    ) && tools.every((entry) => PIECES.every((piece) => !entry.content.includes(piece))),
  );

  await viewAction(
    client,
    await until("the allow button", () => findAction(client, "secrets", /^allow$/u)),
    { kind: "press" },
  );
  await until("the allowlist written", () =>
    existsSync(join(workspace, ".sypi/secrets-allow.json")) ? true : undefined,
  );
  const allow = readFileSync(join(workspace, ".sypi/secrets-allow.json"), "utf8");
  check(
    "the allowlist holds the fingerprint, the rule, the path and a reason, and no secret",
    /"fingerprint": "[0-9a-f]{16}"/u.test(allow) &&
      allow.includes('"reason"') &&
      PIECES.every((piece) => !allow.includes(piece)),
  );
  await until("the panel counts the allowlisted finding", async () =>
    (await panel(client)).includes("1 allowlisted") ? true : undefined,
  );
  shot("secrets-scan-2-allowed.png");

  // Settle guard: turn it on, let the model write a secret into a new file.
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-secrets-scan",
        packageId: "secrets-scan",
        value: { guardOnSettle: true },
      },
    ],
    guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
  await sleep(1500);
  const { ended } = await startMessage(client, "please write the billing client");
  await Promise.race([ended, sleep(90000)]);
  writeFileSync(join(out, "model.log"), fakeModel.output());
  const notes = fakeModel
    .output()
    .split("\n")
    .filter((line) => line.startsWith("SYS "));
  check(
    "the model was told, masked, about the secret it wrote",
    notes.some((line) => line.includes("billing.ts:1") && line.includes("Stripe live key ******")),
  );
  check(
    "the secret itself never reached the model's instructions",
    notes.every((line) => PIECES.every((piece) => !line.includes(piece))),
  );
  shot("secrets-scan-3-guard.png");
  stop();
}
