// bundle-size end to end on the real runtime: the model reads the report of an esbuild metafile (sizes, the
// duplicated package, real gzip of the output on disk); /bundle draws a treemap PNG in the plugin's data
// folder with the tables; the baseline button saves a baseline, a grown build then lists the changed module
// and goes over the growth limit, and the maxGrowthPercent setting turns that verdict to "ok".
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

export const scripts = {
  "bundle report": {
    steps: [{ tool: "bundle.report", args: { top: 5 } }],
    final: "That is the bundle report.",
  },
  "an unknown build": {
    steps: [{ tool: "bundle.report", args: { source: "missing.json" } }],
    final: "No such build.",
  },
};

const metafile = (grow) => ({
  inputs: {},
  outputs: {
    "dist/app.js": {
      bytes: 9000 + grow,
      inputs: {
        "src/main.ts": { bytesInOutput: 1200 + grow },
        "src/ui/button.ts": { bytesInOutput: 800 },
        "node_modules/react/index.js": { bytesInOutput: 4000 },
        "node_modules/lodash/lodash.js": { bytesInOutput: 2000 },
        "node_modules/a/node_modules/lodash/lodash.js": { bytesInOutput: 1000 },
      },
    },
  },
});
const put = (run, name, text) => {
  mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
  writeFileSync(join(run.workspace, name), text);
};
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];

export async function bundleSize({ run, out, model, log }) {
  put(run, "meta.json", JSON.stringify(metafile(0)));
  put(run, "dist/app.js", "console.log(1);\n".repeat(600));
  put(run, "node_modules/lodash/package.json", '{"version":"4.17.21"}');
  put(run, "node_modules/a/node_modules/lodash/package.json", '{"version":"3.10.1"}');
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "bundle-size");
  const { peer, profileId, plugins } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-bundle-size", packageId: "bundle-size", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 90, cols: 130, timeout: 25, ...options }));
  const panel = async () => {
    const { snapshot } = await plugins.contributionSnapshot("qualify");
    const views = snapshot.deliveries.filter(
      ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "bundle",
    );
    return views.at(-1)?.delivery.view.root ?? { children: [] };
  };
  const find = async (id) => walk(await panel()).find((node) => node.nodeId === id);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please give me the bundle report");
  const report = (await results())[0] ?? "";
  check(
    "bundle.report gives the total, the real gzip of the output, the biggest module and the duplicate",
    report.includes("Total 8.79 KiB") &&
      /Gzip \d/u.test(report) &&
      report.includes("node_modules/react/index.js") &&
      report.includes("lodash  2 copies (3.10.1, 4.17.21)"),
  );
  await sendMessage(client, "please try an unknown build");
  check(
    "a build that is not there is refused with the places looked",
    (await results())[1]?.includes("not a file or folder") === true,
  );
  shot("bundle-size-1-transcript.png");

  await pluginCommand(client, "bundle");
  const image = await until("the treemap", () => find("image"));
  const file = image?.path ?? "";
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  check(
    "/bundle draws a PNG treemap in the plugin's data folder",
    file.startsWith(join(run.state, "data", "bundle-size")) &&
      bytes.subarray(1, 4).toString() === "PNG" &&
      bytes.readUInt32BE(16) === 880,
  );
  check(
    "the largest modules are a table with react first and the duplicate is listed",
    JSON.stringify((await find("largest-table"))?.rows?.[0] ?? []).includes("react") &&
      JSON.stringify((await find("duplicates-table"))?.rows ?? []).includes("lodash"),
  );
  shot("bundle-size-2-panel.png", { rows: 100 });

  await viewAction(
    client,
    await until("the baseline button", () => findAction(client, "bundle", /^baseline-save$/u)),
    { kind: "press" },
  );
  check(
    "the baseline is saved in the data folder",
    await until("baseline.json", () =>
      existsSync(join(run.state, "data", "bundle-size", "baseline", "baseline.json")),
    ),
  );
  put(run, "meta.json", JSON.stringify(metafile(600)));
  await pluginCommand(client, "bundle");
  check(
    "a grown build lists the changed module first",
    await until("the changes table", async () =>
      JSON.stringify((await find("changes-table"))?.rows?.[0] ?? []).includes("src/main.ts"),
    ),
  );
  check(
    "growth over the limit is reported OVER",
    JSON.stringify(await find("budget-lines")).includes("OVER: Growth since the baseline +6.7%"),
  );
  shot("bundle-size-3-regression.png", { rows: 100 });

  await configure({ maxGrowthPercent: 10 });
  await pluginCommand(client, "bundle");
  check(
    "the maxGrowthPercent setting turns the verdict to ok",
    await until("an ok verdict", async () =>
      JSON.stringify(await find("budget-lines")).includes("ok: Growth since the baseline"),
    ),
  );
  shot("bundle-size-4-within-limit.png", { rows: 100 });
}
