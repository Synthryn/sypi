// dep-updates end to end on the real runtime with a fake package manager on the plugin's PATH: the model
// lists the outdated packages (versions, jump, advisory, changelog link), /deps draws the panel with
// the chips and the ask / upgrade buttons, a choice narrows it, `/deps upgrade lodash` hands the upgrade
// to deps.upgrade as a model-free run (consent asked, a host job), and the model upgrades a second one.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

const OUTDATED = JSON.stringify({
  lodash: { current: "4.17.20", wanted: "4.17.21", latest: "4.17.21", type: "dependencies" },
  react: { current: "17.0.2", wanted: "17.0.2", latest: "19.1.0", type: "dependencies" },
  vitest: { current: "2.0.0", wanted: "2.1.9", latest: "3.2.0", type: "devDependencies" },
});
const AUDIT = JSON.stringify({
  vulnerabilities: {
    lodash: {
      severity: "high",
      via: [
        { title: "Prototype Pollution in lodash", url: "https://example.test/1", severity: "high" },
      ],
    },
  },
});
/** What `npm outdated` and `npm audit` print (both exit 1 when they find something), and an install that logs. */
const FAKE_NPM = (log) => `#!/bin/sh
case "$1" in
  outdated) cat <<'J'
${OUTDATED}
J
    exit 1 ;;
  audit) cat <<'J'
${AUDIT}
J
    exit 1 ;;
  install) echo "$@" >> "${log}"; sleep 1; echo "added 1 package" ;;
  *) exit 9 ;;
esac
`;

export const scripts = {
  "list the outdated packages": {
    steps: [{ tool: "deps.outdated", args: {} }],
    final: "Those are the outdated packages.",
  },
  "upgrade react": {
    steps: [{ tool: "deps.upgrade", args: { package: "react" } }],
    final: "React is upgraded.",
  },
};

/** The newest /deps panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "deps",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function depUpdates({ run, out, model, log }) {
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "dep-updates");
  const bin = join(run.workspace, ".fake-bin");
  const installs = join(run.workspace, "installs.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "npm"), FAKE_NPM(installs));
  chmodSync(join(bin, "npm"), 0o755);
  writeFileSync(join(run.workspace, "package.json"), JSON.stringify({ name: "app" }));
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-dep-updates",
        packageId: "dep-updates",
        value: { path: [bin], waitSeconds: 10 },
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
  const stop = autoApprove(client);

  await sendMessage(client, "please list the outdated packages");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "deps.outdated listed the packages with versions, jump, advisory and changelog link",
    result(/node:lodash/u) &&
      result(/4\.17\.20/u) &&
      result(/"major"/u) &&
      result(/high: Prototype Pollution in lodash/u) &&
      result(/npmjs\.com\/package\/react\/v\/19\.1\.0/u),
  );
  shot("dep-updates-1-transcript.png", { rows: 80 });

  await pluginCommand(client, "deps", "");
  const listed = await panel(client);
  check(
    "/deps groups by package manager and draws the jump chips",
    listed.includes("npm (3)") &&
      listed.includes("lodash  4.17.20 → 4.17.21") &&
      listed.includes("vitest  2.0.0 → 2.1.9 → 3.2.0") &&
      listed.includes('"label":"major"'),
  );
  check(
    "each package has the ask-the-agent and upgrade buttons with their prepared messages",
    (await findAction(client, "deps", /^client:insert:Upgrade react \(node\) from 17\.0\.2/u)) !==
      undefined &&
      (await findAction(client, "deps", /^client:insert:\/deps upgrade node:react latest$/u)) !==
        undefined,
  );
  shot("dep-updates-2-panel.png");

  await viewAction(
    client,
    await until("the jump choice", () => findAction(client, "deps", /^jump$/u)),
    { kind: "choice", optionId: "major" },
  );
  await until(
    "only the major jumps",
    async () => !(await panel(client)).includes("item:node:lodash"),
  );
  check(
    "the choice narrows the list to react and vitest",
    (await panel(client)).includes("item:node:react"),
  );
  shot("dep-updates-3-major.png");

  await pluginCommand(client, "deps", "upgrade lodash");
  await until("the upgrade command's job", () => (existsSync(installs) ? true : undefined), 60000);
  check(
    "/deps upgrade ran npm install through deps.upgrade with the newest version",
    readFileSync(installs, "utf8").includes("install lodash@4.17.21"),
  );
  await until("the upgrade result in the conversation", async () =>
    (await transcript(client)).some(
      (entry) =>
        entry.kind === "assistant" &&
        /Upgrade of node:lodash from 4\.17\.20 to 4\.17\.21 succeeded/u.test(
          entry.content ?? entry.text ?? "",
        ),
    ),
  );

  await sendMessage(client, "please upgrade react");
  check(
    "the model's deps.upgrade for react ran npm install react@19.1.0",
    readFileSync(installs, "utf8").includes("install react@19.1.0"),
  );
  shot("dep-updates-4-upgraded.png", { rows: 80 });
  stop();
}
