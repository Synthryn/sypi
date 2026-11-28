// code-metrics end to end on the real runtime with a real repository: the model asks for the hotspots
// (a tangled file changed four times ranks above an equally tangled one changed once) and for one
// file's functions; /metrics draws a bar chart PNG in the plugin's data folder with the hotspot,
// language and function tables; choosing the language chart and typing a file change the panel; the
// chartWidth setting changes the picture's width.
import { spawnSync } from "node:child_process";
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
  hotspots: {
    steps: [{ tool: "metrics.query", args: { view: "hotspots" } }],
    final: "Those are the hotspots.",
  },
  "one file": {
    steps: [{ tool: "metrics.query", args: { file: "src/hot.ts" } }],
    final: "Those are its functions.",
  },
  "an unknown file": {
    steps: [{ tool: "metrics.query", args: { file: "src/missing.ts" } }],
    final: "No such file.",
  },
};

const tangle = (tag) => `export function tangle${tag}(a: number, b: string): number {
  if (a > 0 && b) {
    for (const x of [1]) {
      console.log(x ? 1 : 2);
    }
  }
  switch (a) { case 1: break; case 2: break; default: break; }
  try { run(); } catch (e) { fail(e); }
  return a || 0;
}
export function plain(): number {
  return 1;
}
`;

const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];

export async function codeMetrics({ run, out, model, log }) {
  const git = (...args) => {
    const ran = spawnSync("git", args, {
      cwd: run.workspace,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: run.workspace,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_AUTHOR_NAME: "alice",
        GIT_AUTHOR_EMAIL: "alice@example.test",
        GIT_COMMITTER_NAME: "alice",
        GIT_COMMITTER_EMAIL: "alice@example.test",
      },
    });
    if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  };
  const write = (files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
      writeFileSync(join(run.workspace, name), text);
    }
  };
  git("init", "-q");
  write({
    "src/hot.ts": tangle("Hot"),
    "src/calm.ts": tangle("Calm"),
    "src/util.ts": "export const util = 1;\n",
    "lib/tool.py": "def tool(a):\n    if a:\n        return 1\n    return 0\n",
    "main.go": "package main\n\nfunc main() {\n\tif true {\n\t}\n}\n",
  });
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  for (let at = 1; at <= 3; at += 1) {
    write({ "src/hot.ts": `${tangle("Hot")}// change ${at}\n` });
    git("add", "-A");
    git("commit", "-q", "-m", `change ${at}`);
  }

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "code-metrics");
  const { peer, profileId, plugins } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-code-metrics", packageId: "code-metrics", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 80, cols: 130, timeout: 25, ...options }));
  const panel = async () => {
    const { snapshot } = await plugins.contributionSnapshot("qualify");
    const views = snapshot.deliveries.filter(
      ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "metrics",
    );
    return views.at(-1)?.delivery.view.root ?? { children: [] };
  };
  const find = async (id) => walk(await panel()).find((node) => node.nodeId === id);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));
  const width = async () => {
    const path = (await find("image"))?.path ?? "";
    return existsSync(path) ? readFileSync(path).readUInt32BE(16) : 0;
  };

  await sendMessage(client, "which files are hotspots");
  const spots = (await results())[0] ?? "";
  check(
    "metrics.query ranks the tangled, often changed file above its equally tangled twin",
    spots.includes("src/hot.ts") &&
      spots.includes("src/calm.ts") &&
      spots.indexOf("src/hot.ts") < spots.indexOf("src/calm.ts") &&
      spots.includes("complexity 9"),
  );
  await sendMessage(client, "show me one file");
  const one = (await results())[1] ?? "";
  check(
    "one file lists its functions worst first with line numbers",
    one.includes("tangleHot") && one.includes("1-10") && one.includes("4 commits"),
  );
  await sendMessage(client, "try an unknown file");
  check(
    "a file outside the measured set is refused",
    (await results())[2]?.includes("is not measured") === true,
  );
  shot("code-metrics-1-transcript.png");

  await pluginCommand(client, "metrics", "");
  const image = await until("the chart", () => find("image"));
  const file = image?.path ?? "";
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  check(
    "/metrics draws a PNG chart in the plugin's data folder",
    file.startsWith(join(run.state, "data", "code-metrics")) &&
      bytes.subarray(1, 4).toString() === "PNG",
  );
  const table = await find("hotspots");
  check(
    "the hotspots are a table with the hottest file first",
    JSON.stringify(table?.rows?.[0] ?? []).includes("src/hot.ts"),
  );
  check(
    "the hottest file's function table is open",
    JSON.stringify((await find("functions"))?.rows?.[0] ?? []).includes("tangleHot"),
  );
  shot("code-metrics-2-panel.png", { rows: 100 });
  const first = await width();

  await viewAction(
    client,
    await until("the chart choice", () => findAction(client, "metrics", /^chart$/u)),
    { kind: "choice", optionId: "languages" },
  );
  check(
    "choosing the language chart relabels the chart group",
    await until("the languages chart", async () =>
      JSON.stringify(await find("chart-group")).includes("Languages"),
    ),
  );
  await viewAction(
    client,
    await until("the file box", () => findAction(client, "metrics", /^file$/u)),
    { kind: "input", text: "calm.ts" },
  );
  check(
    "typing a file opens its detail",
    await until("calm.ts detail", async () =>
      JSON.stringify(await find("detail")).includes("src/calm.ts"),
    ),
  );

  await configure({ chartWidth: 900 });
  await pluginCommand(client, "metrics", "");
  check(
    "the chartWidth setting widens the picture",
    await until("a wider picture", async () => (await width()) === 900 && first === 560),
  );
  shot("code-metrics-3-wide.png", { rows: 100 });
}
