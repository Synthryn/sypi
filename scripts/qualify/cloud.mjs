// cloud end to end over fake aws/gcloud/az clients: the model asks who it is and lists instances,
// reads a function's logs, is refused a secret read through the read-only tool and a change the
// settings do not allow, runs an allowed change only after its every-call approval (the exact
// command shown), is refused on a production account until the call sets allowProduction; the
// status line names the account; /cloud shows the instances table, switches to a production
// account (danger tone) and describes an instance.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installFakeClouds } from "./fake-cloud.mjs";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  startMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const START = "aws ec2 start-instances --instance-ids i-0def";

export const scripts = {
  "who am i": { steps: [{ tool: "cloud.whoami", args: {} }], final: "That is who I am." },
  "list the instances": {
    steps: [{ tool: "cloud.list", args: { provider: "aws", kind: "instances" } }],
    final: "Those are the instances.",
  },
  "read the logs": {
    steps: [{ tool: "cloud.logs", args: { provider: "aws", service: "resize" } }],
    final: "Those are the logs.",
  },
  "read a secret": {
    steps: [
      {
        tool: "cloud.query",
        args: { command: "aws ssm get-parameter --name db --with-decryption" },
      },
    ],
    final: "The secret read was refused.",
  },
  "terminate the batch": {
    steps: [
      { tool: "cloud.run", args: { command: "aws ec2 terminate-instances --instance-ids i-0def" } },
    ],
    final: "Terminate was refused.",
  },
  "start the batch": {
    steps: [{ tool: "cloud.run", args: { command: START } }],
    final: "Started it.",
  },
  "start production": {
    steps: [{ tool: "cloud.run", args: { command: START, account: "prod-main" } }],
    final: "Production refused it.",
  },
  "force production": {
    steps: [
      { tool: "cloud.run", args: { command: START, account: "prod-main", allowProduction: true } },
    ],
    final: "Production started after the explicit flag.",
  },
};

const delivered = async ({ plugins }, viewId) => {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  return snapshot.deliveries
    .filter(({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === viewId)
    .map(({ delivery }) => delivery.view.root);
};
const panel = async (client) => JSON.stringify((await delivered(client, "cloud")).at(-1) ?? "");
const status = async (client) => (await delivered(client, "cloud-status")).at(-1);

/** Sends a message and watches, while its turn runs, for a status segment that satisfies `want`. */
async function statusWhile(client, text, want) {
  const { ended } = await startMessage(client, text);
  const state = { over: false };
  void ended.then(() => {
    state.over = true;
    return true;
  });
  let seen;
  while (!state.over && seen === undefined) {
    const root = await status(client);
    if (root !== undefined && want(root)) seen = root;
    else await sleep(20);
  }
  await ended;
  return seen;
}

export async function cloud({ run, out, model, log }) {
  const paths = installFakeClouds(join(out, "bin"));
  const calls = () =>
    readFileSync(join(out, "bin", "calls.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const changes = () => calls().filter((entry) => entry.args[1] === "start-instances");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "cloud");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-cloud",
        packageId: "cloud",
        value: { ...paths, allowCommands: ["aws ec2 start-instances"], panelRows: 8 },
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
    "who am i",
    "list the instances",
    "read the logs",
    "read a secret",
    "terminate the batch",
    "start the batch",
  ])
    await sendMessage(client, `please ${prompt}`);
  const tools = () =>
    transcript(client).then((rows) => rows.filter((entry) => entry.kind === "tool"));
  const result = async (pattern) => (await tools()).some((entry) => pattern.test(entry.content));
  check(
    "whoami answered for aws with the caller's arn",
    await result(/arn:aws:iam::111122223333:user\/dev/u),
  );
  check(
    "the instances came back as a table",
    (await result(/web-1/u)) && (await result(/batch-1/u)),
  );
  check("the function's logs came back", await result(/resized 3 images/u));
  check(
    "a secret read and an unlisted change were refused before the client ran",
    (await result(/not on the read-only list/u)) &&
      (await result(/allowCommands setting does not list it/u)) &&
      !calls().some(
        (entry) =>
          entry.args.includes("get-parameter") || entry.args.includes("terminate-instances"),
      ),
  );
  check(
    "the allowed change asked on its own (every call) and showed the exact command",
    asked.some(
      (text) =>
        text.includes('"everyCall":true') &&
        text.includes("start-instances") &&
        text.includes("i-0def"),
    ),
  );
  check("the allowed change reached the client once", changes().length === 1);
  const named = await statusWhile(
    client,
    "please list the instances",
    (root) => root.text === "aws default",
  );
  check("the status line names the account while a turn runs", named?.text === "aws default");
  shot("cloud-1-transcript.png", { rows: 90 });

  await sendMessage(client, "please start production");
  check(
    "production was refused and nothing reached the client for it",
    (await result(/production account/u)) && changes().length === 1,
  );
  await sendMessage(client, "please force production");
  check(
    "allowProduction let the one production change through",
    changes().length === 2 && changes().at(-1).profile === "prod-main",
  );

  await pluginCommand(client, "cloud", "");
  const listed = await panel(client);
  check(
    "/cloud shows the instances table under the account badge",
    listed.includes('"table"') && listed.includes("web-1") && listed.includes("default"),
  );
  shot("cloud-2-panel.png");
  await viewAction(
    client,
    await until("the account choice", () => findAction(client, "cloud", /^account$/u)),
    {
      kind: "choice",
      optionId: "prod-main",
    },
  );
  await until("prod-main in the danger tone", async () =>
    (await panel(client)).includes('"tone":"danger"'),
  );
  shot("cloud-3-production.png");
  await viewAction(
    client,
    await until("the describe box", () => findAction(client, "cloud", /^describe$/u)),
    {
      kind: "input",
      text: "web-1",
    },
  );
  await until("the description", async () => (await panel(client)).includes("PrivateIpAddress"));
  shot("cloud-4-describe.png");
}
