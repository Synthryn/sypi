// env-doctor end to end on the real runtime with fake toolchain programs first on the plugin's PATH:
// the model checks the toolchain (wanted and installed versions, install commands, none run), /doctor
// draws the badges, the table, a copy button per install command and the ask-the-agent button, and a choice
// widens the table to every check.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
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

/** Programs that print what the real ones would for the given versions. */
const FAKES = {
  node: "echo v18.19.0",
  pnpm: "echo 8.15.0",
  python3: "echo Python 3.12.4",
  mise: "echo mise 2024.1.0",
};

export const scripts = {
  "check the toolchain": {
    steps: [{ tool: "doctor.check", args: { kind: "issues" } }],
    final: "Those are the toolchain problems.",
  },
};

/** The newest /doctor panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "env-doctor",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function envDoctor({ run, out, model, log }) {
  const workspace = run.workspace;
  const bin = join(workspace, ".fake-bin");
  mkdirSync(bin, { recursive: true });
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(workspace, ".nvmrc"), "20.11.1\n");
  writeFileSync(join(workspace, ".python-version"), "3.12\n");
  writeFileSync(
    join(workspace, "package.json"),
    JSON.stringify({ name: "app", packageManager: "pnpm@9.1.0" }),
  );
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "env-doctor");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-env-doctor",
        packageId: "env-doctor",
        value: {
          path: [bin],
          platform: "linux",
          tools: ["definitely-not-installed-cli"],
          dockerDaemon: false,
        },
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
        timeout: 20,
        ...options,
      }),
    );

  await sendMessage(client, "please check the toolchain");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "doctor.check named the mismatching and missing tools with wanted and installed versions",
    result(/20\.11\.1/u) &&
      result(/18\.19\.0/u) &&
      result(/pnpm/u) &&
      result(/8\.15\.0/u) &&
      result(/definitely-not-installed-cli/u) &&
      result(/missing/u),
  );

  await pluginCommand(client, "doctor", "");
  const drawn = await panel(client);
  check(
    "/doctor draws badges and a table with the problems and not the passing python",
    drawn.includes('"kind":"badges"') &&
      drawn.includes("2 mismatch") &&
      drawn.includes("1 missing") &&
      drawn.includes('"kind":"table"') &&
      !drawn.includes('"python"'),
  );
  check(
    "each problem has a copy button for the version manager found, and the ask-the-agent button",
    (await findAction(client, "env-doctor", /^client:copy:mise use node@20\.11\.1$/u)) !==
      undefined &&
      (await findAction(client, "env-doctor", /^client:copy:sudo apt install nodejs npm$/u)) !==
        undefined &&
      (await findAction(client, "env-doctor", /^client:insert:payload:fix$/u)) !== undefined,
  );
  shot("env-doctor-1-panel.png");

  await viewAction(
    client,
    await until("the view choice", () => findAction(client, "env-doctor", /^view$/u)),
    { kind: "choice", optionId: "all" },
  );
  await until("every check in the table", async () => (await panel(client)).includes('"python"'));
  shot("env-doctor-2-all.png");
}
