// profiler end to end: the model profiles a Node script (the real --cpu-prof, a call tree and a flame
// graph PNG in the plugin's data folder), profiles go tests (real pprof) and a command with macOS sample
// where those exist, and reads a V8 profile from the workspace; /profile shows the table for a file
// opened from its box, and the topFunctions setting changes how many rows come back.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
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

const SPIN =
  "function spin() { const end = Date.now() + 1500; let x = 0; while (Date.now() < end) x += Math.sqrt(x + 1); return x; }\nspin();\n";
const call = (functionName, lineNumber) => ({
  functionName,
  url: "file:///app/main.js",
  lineNumber,
});
const CPU_PROFILE = {
  nodes: [
    { id: 1, callFrame: call("(root)", 0), children: [2] },
    { id: 2, callFrame: call("main", 9), children: [3, 4] },
    { id: 3, callFrame: call("hot", 19), children: [] },
    { id: 4, callFrame: call("cold", 29), children: [] },
  ],
  samples: [3, 3, 3, 3, 4, 2],
  timeDeltas: [0, 1000, 1000, 1000, 1000, 1000],
};
const GO_TEST =
  'package prof\n\nimport "testing"\n\nfunc fib(n int) int {\n\tif n < 2 {\n\t\treturn n\n\t}\n\treturn fib(n-1) + fib(n-2)\n}\n\nfunc TestFib(t *testing.T) {\n\tif fib(39) == 0 {\n\t\tt.Fatal()\n\t}\n}\n';
const hasGo =
  spawnSync("go", ["version"], {
    env: { PATH: "/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin" },
  }).status === 0;

export const scripts = {
  "profile the spinner": {
    steps: [{ tool: "profile.run", args: { command: `${process.execPath} spin.js` } }],
    final: "Profiled the spinner.",
  },
  "read the fixture": {
    steps: [{ tool: "profile.read", args: { file: "app.cpuprofile" } }],
    final: "Read the fixture.",
  },
  "profile the go tests": {
    steps: [{ tool: "profile.run", args: { command: "go test -count=1 .", kind: "go" } }],
    final: "Profiled the go tests.",
  },
  "sample the spinner": {
    steps: [
      { tool: "profile.run", args: { command: `${process.execPath} spin.js`, kind: "sample" } },
    ],
    final: "Sampled the spinner.",
  },
  "read the outside file": {
    steps: [{ tool: "profile.read", args: { file: "/etc/hosts" } }],
    final: "Refused.",
  },
};

/** Width, height and the pixel at (x, y) of a PNG this plugin wrote (8-bit RGBA, filter 0). */
function inspect(file, x, y) {
  const bytes = readFileSync(file);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const data = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at))
    if (bytes.toString("latin1", at + 4, at + 8) === "IDAT")
      data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(data));
  const i = y * (width * 4 + 1) + 1 + x * 4;
  return { width, height, pixel: [...raw.subarray(i, i + 4)] };
}

/** The newest /profile panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "profile",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function profiler({ run, out, model, log }) {
  writeFileSync(join(run.workspace, "spin.js"), SPIN);
  writeFileSync(join(run.workspace, "app.cpuprofile"), JSON.stringify(CPU_PROFILE));
  if (hasGo) {
    writeFileSync(join(run.workspace, "go.mod"), "module prof\n\ngo 1.21\n");
    writeFileSync(join(run.workspace, "prof_test.go"), GO_TEST);
  }
  const data = join(run.state, "data", "profiler", "runs");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "profiler");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-profiler", packageId: "profiler", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  await configure({ topFunctions: 5 });
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 70, cols: 130, timeout: 20, ...options }));
  const stop = autoApprove(client);
  const tools = async () => (await transcript(client)).filter((entry) => entry.kind === "tool");
  const results = async () => (await tools()).map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please profile the spinner");
  const first = (await results())[0] ?? "";
  check(
    "profile.run profiled the Node script: ok, node-cpu, spin on top",
    /"ok":\s*true/u.test(first) && /"kind":\s*"node-cpu"/u.test(first) && /"spin"/u.test(first),
  );
  const runs = () => (existsSync(data) ? readdirSync(data) : []);
  const flame = join(data, runs()[0] ?? "none", "flame.png");
  check("the flame graph PNG is in the plugin's data folder", existsSync(flame));
  const picture = existsSync(flame) ? inspect(flame, 0, 0) : undefined;
  check(
    "it is a wide picture painted in the dark theme's canvas colour",
    picture !== undefined &&
      picture.width === 1400 &&
      picture.height > 40 &&
      picture.pixel.join() === [0x19, 0x19, 0x19, 255].join(),
  );
  check("the settings' topFunctions limit applies (5 rows at most)", rowCount(first) <= 5);
  shot("profiler-1-transcript.png");

  await sendMessage(client, "please read the fixture");
  const second = (await results())[1] ?? "";
  check(
    "profile.read read the V8 profile: hot first with 4000 us",
    /"ok":\s*true/u.test(second) &&
      /"hot","4000","4000","66\.7%","66\.7%","\/app\/main\.js:20"/u.test(second),
  );
  await sendMessage(client, "please read the outside file");
  check(
    "a file outside the workspace is refused as a result",
    ((await results())[2] ?? "").includes("Only files in the workspace"),
  );
  if (hasGo) {
    await sendMessage(client, "please profile the go tests");
    const goResult = (await results()).at(-1) ?? "";
    check(
      "go test was profiled through its pprof file",
      /"kind":\s*"go"/u.test(goResult) && /prof\.fib/u.test(goResult),
    );
  }
  if (process.platform === "darwin") {
    await sendMessage(client, "please sample the spinner");
    const sampled = (await results()).at(-1) ?? "";
    check(
      "macOS sample profiled the running command",
      /"kind":\s*"sample"/u.test(sampled) && /"ok":\s*true/u.test(sampled),
    );
  }

  await configure({ topFunctions: 2 });
  await pluginCommand(client, "profile", "open app.cpuprofile");
  const opened = await panel(client);
  check(
    "/profile open shows the file's table, flame graph and call tree",
    opened.includes('"hot"') && opened.includes("Flame graph") && opened.includes("Call tree"),
  );
  check("the changed topFunctions setting shows (2 rows: hot, main)", !opened.includes('"cold"'));
  shot("profiler-2-panel.png", { rows: 60 });

  await viewAction(
    client,
    await until("the run box", () => findAction(client, "profile", /^run$/u)),
    {
      kind: "input",
      text: "no-such-program-xyz",
    },
  );
  const notice = await until("the not installed notice", async () =>
    (await panel(client)).includes("no-such-program-xyz is not installed"),
  );
  check("a command typed in the panel reports a missing program", notice);
  stop();
}

/** Rows in the first result's table. */
function rowCount(text) {
  const rows = /"rows":\s*\[(.*?)\],"tree"/su.exec(text)?.[1] ?? "";
  return rows === "" ? 0 : rows.split("],[").length;
}
