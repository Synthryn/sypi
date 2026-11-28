// benchmarks end to end: a command of the settings prints benchmark results; the model runs it and saves
// a baseline (table, chart PNG in the data folder), runs it slower against that baseline (regressions,
// percent change) and compares without running; /bench shows the table with its regression highlighting,
// and the thresholdPercent setting changes whether the same run is a regression.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  useFakeModel,
} from "./lib.mjs";

const FAKE = `const fs = require("node:fs");
const k = Number(fs.readFileSync("scale.txt", "utf8"));
console.log(JSON.stringify({ name: "parse", mean: 1000 * k, unit: "us", stddev: 50 * k }));
console.log(JSON.stringify({ name: "render", mean: 2 * k, unit: "ms" }));
`;

export const scripts = {
  "run and save the baseline": {
    steps: [{ tool: "bench.run", args: { suite: "custom", saveAs: "main" } }],
    final: "Saved the baseline.",
  },
  "run against the baseline": {
    steps: [{ tool: "bench.run", args: { baseline: "main" } }],
    final: "Compared the run.",
  },
  "compare with the baseline": {
    steps: [{ tool: "bench.compare", args: { baseline: "main" } }],
    final: "Compared.",
  },
  "compare with a missing baseline": {
    steps: [{ tool: "bench.compare", args: { baseline: "nope" } }],
    final: "Refused.",
  },
};

/** The newest /bench panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "bench",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function benchmarks({ run, out, model, log }) {
  writeFileSync(join(run.workspace, "fake.js"), FAKE);
  writeFileSync(join(run.workspace, "scale.txt"), "1");
  const data = join(run.state, "data", "benchmarks");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "benchmarks");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-benchmarks", packageId: "benchmarks", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  const command = `${process.execPath} fake.js`;
  await configure({ command, thresholdPercent: 5 });
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 60, cols: 130, timeout: 20, ...options }));
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please run and save the baseline");
  const first = (await results())[0] ?? "";
  check(
    "bench.run ran the configured command: ok, both benchmarks in the table, saved as main",
    /"ok":\s*true/u.test(first) &&
      /"parse","1\.00 ms","50\.0 µs","1\.00k"/u.test(first) &&
      /"saved":\s*"main"/u.test(first),
  );
  check(
    "the baseline is a file in the plugin's data folder",
    existsSync(join(data, "baselines", "main.json")),
  );
  const charts = join(data, "charts");
  const picture = existsSync(charts) ? readdirSync(charts)[0] : undefined;
  check(
    "the bar chart is a PNG in the data folder, 900 px wide",
    picture !== undefined && readFileSync(join(charts, picture)).readUInt32BE(16) === 900,
  );

  writeFileSync(join(run.workspace, "scale.txt"), "1.2");
  await sendMessage(client, "please run against the baseline");
  const second = (await results())[1] ?? "";
  check(
    "a 20% slower run is two regressions with +20.0% and the slower status",
    /"regressions":\s*2/u.test(second) && /"\+20\.0%"/u.test(second) && second.includes("▲ slower"),
  );

  await sendMessage(client, "please compare with the baseline");
  check(
    "bench.compare sets the latest run against the baseline without running",
    /"ok":\s*true/u.test((await results())[2] ?? "") &&
      /"regressions":\s*2/u.test((await results())[2] ?? ""),
  );
  await sendMessage(client, "please compare with a missing baseline");
  check(
    "a missing baseline is a refusal as a result",
    ((await results())[3] ?? "").includes("No baseline named nope"),
  );

  await pluginCommand(client, "bench", "run --baseline main");
  const opened = await panel(client);
  check(
    "/bench shows the summary, the table with regression status and the chart",
    opened.includes("2 slower") &&
      opened.includes("▲ slower") &&
      opened.includes("Benchmark chart"),
  );
  shot("benchmarks-1-panel.png");

  await configure({ command, thresholdPercent: 30 });
  await pluginCommand(client, "bench", "run --baseline main");
  const calm = await panel(client);
  check(
    "the thresholdPercent setting changes the verdict: at 30% the same run is the same",
    calm.includes("0 slower") && !calm.includes("▲ slower"),
  );
  shot("benchmarks-2-threshold.png");
  stop();
}
