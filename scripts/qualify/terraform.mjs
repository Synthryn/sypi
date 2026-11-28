// terraform end to end over a fake terraform: the model plans a directory (a table of changes with
// per-attribute text, secrets hidden) and gets a digest; applies only the saved plan with that digest
// (the approval is every-call, the plan is spent afterwards, a made-up digest is refused); a plan in a
// protected workspace is refused until the call sets allowProtected; validate, fmt (check only) and the
// state tools answer; the status line names the workspace; /tf shows the plan as chips, a table and the
// attributes of the chosen resource, with a button that fills the apply request.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFakeTerraform } from "./fake-terraform.mjs";
import {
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

// The digest ties an apply to the plan file's bytes and to the directory and workspace it was made for.
const digest = (dir, workspace) =>
  createHash("sha256").update(`${dir}\n${workspace}\nfake plan\n`).digest("hex").slice(0, 32);
const reviewed = digest("infra", "default");
const production = digest("envs/prod", "production");

export const scripts = {
  "plan the infra": {
    steps: [{ tool: "tf.plan", args: { dir: "infra" } }],
    final: "That is the plan.",
  },
  "validate the infra": {
    steps: [{ tool: "tf.validate", args: { dir: "infra" } }],
    final: "It is valid.",
  },
  "check the formatting": {
    steps: [{ tool: "tf.fmt", args: { dir: "infra" } }],
    final: "One file needs formatting.",
  },
  "list the state": {
    steps: [{ tool: "tf.state.list", args: { dir: "infra" } }],
    final: "Those are the resources.",
  },
  "show the database": {
    steps: [{ tool: "tf.state.show", args: { dir: "infra", address: "aws_db_instance.main" } }],
    final: "That is the database.",
  },
  "apply the reviewed plan": {
    steps: [{ tool: "tf.apply", args: { dir: "infra", digest: reviewed } }],
    final: "Applied what was reviewed.",
  },
  "apply a made up plan": {
    steps: [{ tool: "tf.apply", args: { digest: "0".repeat(32) } }],
    final: "That plan does not exist.",
  },
  "plan production": {
    steps: [{ tool: "tf.plan", args: { dir: "envs/prod" } }],
    final: "That is the production plan.",
  },
  "apply production": {
    steps: [{ tool: "tf.apply", args: { digest: production } }],
    final: "Production refused it.",
  },
  "force production": {
    steps: [{ tool: "tf.apply", args: { digest: production, allowProtected: true } }],
    final: "Production applied after the explicit flag.",
  },
};

const delivered = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  return snapshot.deliveries
    .filter(({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId)
    .map(({ delivery }) => delivery.view.root);
};
const panel = async (client) => JSON.stringify((await delivered(client, "terraform")).at(-1) ?? "");

export async function terraform({ run, out, model, log }) {
  const bin = installFakeTerraform(join(out, "bin"));
  const calls = () =>
    readFileSync(join(bin, "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const applies = () => calls().filter((call) => call[2] === "apply");
  for (const [dir, workspace] of [
    ["infra", ""],
    ["envs/prod", "production"],
  ]) {
    mkdirSync(join(run.workspace, dir, ".terraform"), { recursive: true });
    writeFileSync(join(run.workspace, dir, "main.tf"), 'resource "aws_instance" "web" {}\n');
    if (workspace) writeFileSync(join(run.workspace, dir, ".terraform", "environment"), workspace);
  }
  writeFileSync(join(run.workspace, "infra", "unformatted.txt"), "main.tf\n");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "terraform");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-terraform",
        packageId: "terraform",
        value: { path: [bin], dir: "infra", panelRows: 8 },
      },
    ],
    guard,
  );
  await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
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
  const asked = [];
  peer.onPluginApproval((approval) => asked.push(approval.operation));

  for (const prompt of [
    "plan the infra",
    "validate the infra",
    "check the formatting",
    "list the state",
    "show the database",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = () =>
    transcript(client).then((rows) => rows.filter((entry) => entry.kind === "tool"));
  const result = async (pattern) => (await tools()).some((entry) => pattern.test(entry.content));
  check(
    "the plan came back as a table of changes with the digest, and the secret stayed hidden",
    (await result(/aws_instance\.web/u)) &&
      (await result(new RegExp(reviewed, "u"))) &&
      (await result(/forces replacement/u)) &&
      !(await result(/hunter\d-secret/u)),
  );
  check(
    "validate and the fmt check answered",
    (await result(/The configuration is valid/u)) && (await result(/\+a = 1/u)),
  );
  check(
    "fmt only checked: no call wrote a file",
    calls()
      .filter((call) => call[2] === "fmt")
      .every((call) => call.includes("-check")),
  );
  check(
    "state list and state show answered, the password hidden",
    (await result(/aws_db_instance\.main/u)) && !(await result(/hunter2-secret/u)),
  );
  shot("terraform-1-transcript.png", { rows: 90 });

  await sendMessage(client, "please apply a made up plan");
  check(
    "a digest nobody planned was refused and nothing was applied",
    (await result(/no saved plan/u)) && applies().length === 0,
  );
  await sendMessage(client, "please apply the reviewed plan");
  check(
    "the reviewed plan applied, as the saved file, in the plan's workspace",
    applies().length === 1 &&
      applies()[0][3] === "-input=false" &&
      applies()[0].at(-1).includes(`${reviewed}.tfplan`) &&
      (await result(/Apply complete! Resources: 1 added/u)),
  );
  check(
    "the apply asked on its own (every call) and named its digest",
    asked.some((text) => text.includes('"everyCall":true') && text.includes(reviewed)),
  );
  await sendMessage(client, "please apply the reviewed plan");
  check("the plan was spent: a second apply was refused", applies().length === 1);

  await sendMessage(client, "please plan production");
  await sendMessage(client, "please apply production");
  check(
    "production (a protected workspace and directory) was refused and nothing reached terraform for it",
    (await result(/protected place/u)) && applies().length === 1,
  );
  await sendMessage(client, "please force production");
  check(
    "allowProtected let the one production apply through, in the production workspace",
    applies().length === 2 && applies()[1][0] === "production",
  );

  const { ended } = await startMessage(client, "please validate the infra");
  await ended;
  const status = (await delivered(client, "terraform-status")).at(-1);
  check("the status line names the workspace", status?.text === "tf default");

  await pluginCommand(client, "tf", "");
  await viewAction(
    client,
    await until("the Plan button", () => findAction(client, "terraform", /^run:plan$/u)),
    { kind: "press" },
  );
  await until("the plan table", async () => (await panel(client)).includes("aws_lb.main"));
  const shown = await panel(client);
  check(
    "/tf shows the change chips, the table and the attributes of the first resource",
    shown.includes("1 to add") &&
      shown.includes("1 to replace") &&
      shown.includes('"table"') &&
      shown.includes('"diff"') &&
      shown.includes("ami-2") &&
      !shown.includes("hunter"),
  );
  check(
    "the panel offers to ask the agent to apply, never to apply itself",
    shown.includes("client:insert:Apply the saved Terraform plan") && !shown.includes("run:apply"),
  );
  shot("terraform-2-panel.png");
  await viewAction(
    client,
    await until("the replace row", () => findAction(client, "terraform", /^select:3$/u)),
    { kind: "press" },
  );
  await until("the replace attributes", async () => (await panel(client)).includes("lb-b"));
  shot("terraform-3-attributes.png");
}
