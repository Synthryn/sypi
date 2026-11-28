// dep-graph end to end on the real runtime with a workspace in all four languages: the model asks what
// breaks when util.ts changes (reverse imports) and for the overview (a cycle, the most imported file); /imports
// draws a PNG around a file in the plugin's data folder with the table and cycle list; choosing a direction
// and typing a file change it; the columnWidth setting changes the picture's width.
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
  "what breaks": {
    steps: [{ tool: "deps.query", args: { file: "src/util.ts", direction: "in", depth: 3 } }],
    final: "Those files import it.",
  },
  "dependency overview": {
    steps: [{ tool: "deps.query", args: {} }],
    final: "That is the overview.",
  },
  "an unknown file": {
    steps: [{ tool: "deps.query", args: { file: "src/missing.ts" } }],
    final: "No such file.",
  },
};

const FILES = {
  "src/main.ts": 'import { run } from "./app";\nrun();\n',
  "src/app.ts":
    'import { core } from "./core";\nimport { cli } from "./cli";\nexport const run = () => [core, cli];\n',
  "src/core.ts":
    'import { util } from "./util";\nimport { store } from "./store";\nexport const core = [util, store];\n',
  "src/store.ts": 'import { core } from "./core";\nexport const store = core;\n',
  "src/cli.ts": 'import { util } from "./util";\nexport const cli = util;\n',
  "src/util.ts": "export const util = 1;\n",
  "src/lone.ts": "export const lone = 1;\n",
  "py/pkg/__init__.py": "",
  "py/pkg/a.py": "from . import b\nfrom .c import thing\n",
  "py/pkg/b.py": "",
  "py/pkg/c.py": "thing = 1\n",
  "go.mod": "module example.com/app\n\ngo 1.22\n",
  "cmd/main.go": 'package main\n\nimport "example.com/app/util"\n',
  "util/u.go": "package util\n",
  "rs/src/main.rs": "mod a;\nuse crate::a::Thing;\n",
  "rs/src/a.rs": "pub struct Thing;\n",
};

const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];

export async function depGraph({ run, out, model, log }) {
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(run.workspace, name)), { recursive: true });
    writeFileSync(join(run.workspace, name), text);
  }
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "dep-graph");
  const { peer, profileId, plugins } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-dep-graph", packageId: "dep-graph", value }],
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
      ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "deps",
    );
    return views.at(-1)?.delivery.view.root ?? { children: [] };
  };
  const find = async (id) => walk(await panel()).find((node) => node.nodeId === id);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please tell me what breaks");
  const reverse = (await results())[0] ?? "";
  check(
    "deps.query in lists the importers of util.ts by level, through others too",
    reverse.includes("src/core.ts") &&
      reverse.includes("src/app.ts") &&
      reverse.includes("src/main.ts"),
  );
  await sendMessage(client, "give me the dependency overview");
  const overview = (await results())[1] ?? "";
  check(
    "the overview names the cycle, the busiest file and the file nothing imports",
    overview.includes("src/core.ts -> src/store.ts -> src/core.ts") &&
      overview.includes("src/util.ts") &&
      overview.includes("src/lone.ts"),
  );
  await sendMessage(client, "please try an unknown file");
  check(
    "a file outside the graph is refused",
    (await results())[2]?.includes("not in the import graph") === true,
  );
  shot("dep-graph-1-transcript.png");

  await pluginCommand(client, "imports", "core.ts");
  const image = await until("the picture", () => find("image"));
  const file = image?.path ?? "";
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  const width = bytes.length > 24 ? bytes.readUInt32BE(16) : 0;
  check(
    "/imports draws a PNG in the plugin's data folder",
    file.startsWith(join(run.state, "data", "dep-graph")) &&
      bytes.subarray(1, 4).toString() === "PNG",
  );
  const table = await find("busiest");
  check(
    "the most imported files are a table with core.ts first",
    JSON.stringify(table?.rows?.[0] ?? []).includes("src/core.ts"),
  );
  check("the cycle is listed", JSON.stringify(await find("cycles-lines")).includes("src/store.ts"));
  shot("dep-graph-2-panel.png", { rows: 90 });

  await viewAction(
    client,
    await until("the direction choice", () => findAction(client, "deps", /^direction$/u)),
    { kind: "choice", optionId: "out" },
  );
  check(
    "choosing 'what it imports' drops the importer columns: a narrower picture",
    await until("a narrower picture", async () => {
      const path = (await find("image"))?.path ?? "";
      return existsSync(path) && readFileSync(path).readUInt32BE(16) < width;
    }),
  );
  await viewAction(
    client,
    await until("the file box", () => findAction(client, "deps", /^file$/u)),
    { kind: "input", text: "util.ts" },
  );
  check(
    "typing a file focuses it",
    await until("util.ts focused", async () =>
      JSON.stringify(await find("focus-note")).includes("src/util.ts"),
    ),
  );

  await configure({ columnWidth: 310 });
  await pluginCommand(client, "imports", "core.ts both");
  check(
    "the columnWidth setting widens the picture",
    await until("a wider picture", async () => {
      const path = (await find("image"))?.path ?? "";
      return existsSync(path) && readFileSync(path).readUInt32BE(16) > width;
    }),
  );
  shot("dep-graph-3-wide.png", { rows: 90 });
}
