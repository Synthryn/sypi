// coverage end to end over a small git project: an lcov report (paths from another machine), a changed
// file, and a configured command that writes a better report. The model reads the report and the missed
// lines of one file; `/coverage` shows bars, the table and diff coverage; a pressed file shows its missed
// lines as code with a mark and the ask button; Run starts the command as a host job and Refresh shows
// the new totals.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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

const CALC = `export function add(a, b) {
  return a + b;
}

export function div(a, b) {
  if (b === 0) {
    throw new Error("zero");
  }
  return a / b;
}
`;
const UTIL = `export const clamp = (n) => {
  if (n < 0) return 0;
  if (n > 10) return 10;
  return n;
};
`;
const LCOV = `TN:
SF:/home/ci/work/app/src/calc.js
FNF:2
FNH:2
DA:2,3
DA:6,2
DA:7,0
DA:9,2
BRDA:6,0,0,1
BRDA:6,0,1,-
end_of_record
SF:/home/ci/work/app/src/util.js
DA:2,1
DA:3,0
DA:4,0
end_of_record
`;
const BETTER = `#!/bin/sh
mkdir -p coverage
cat > coverage/lcov.info <<'EOT'
SF:src/calc.js
DA:2,3
DA:6,2
DA:7,1
DA:9,2
end_of_record
SF:src/util.js
DA:2,1
DA:3,1
DA:4,1
end_of_record
EOT
echo "coverage written"
`;

export const scripts = {
  "read the coverage report": {
    steps: [{ tool: "coverage.report", args: { diff: true } }],
    final: "That is the coverage.",
  },
  "list the missed lines of util": {
    steps: [{ tool: "coverage.uncovered", args: { file: "util.js" } }],
    final: "Those lines are not run.",
  },
};

/** The newest /coverage panel as one JSON string. */
async function view({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "coverage",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function coverage({ run, out, model, log }) {
  const root = run.workspace;
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=q", "-c", "user.email=q@q", ...args], { cwd: root });
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "src/calc.js"), CALC);
  writeFileSync(join(root, "src/util.js"), UTIL);
  writeFileSync(join(root, ".gitignore"), "coverage/\n");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "feature");
  writeFileSync(join(root, "src/calc.js"), CALC.replace('"zero"', '"divide by zero"'));
  mkdirSync(join(root, "coverage"), { recursive: true });
  writeFileSync(join(root, "coverage/lcov.info"), LCOV);
  writeFileSync(join(root, "bin/make-coverage"), BETTER);
  chmodSync(join(root, "bin/make-coverage"), 0o755);

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "coverage");
  const { peer, profileId } = client;
  await peer.openProfileEditor(profileId);
  const guard = peer.getProfileEditorState(profileId)?.guard;
  await peer.setPluginSettings(
    profileId,
    [
      {
        origin: "local:sypi-coverage",
        packageId: "coverage",
        value: { command: ["bin/make-coverage"] },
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

  for (const prompt of ["read the coverage report", "list the missed lines of util"])
    await sendMessage(client, `please ${prompt}`);
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check(
    "coverage.report gave the totals and the least covered file first",
    result(/Line coverage 57\.1% \(4\/7\)/u) &&
      result(/src\/util\.js {2}33\.3% \(1\/3\) {2}uncovered 3-4/u),
  );
  check(
    "the report's foreign absolute paths were found in the workspace",
    result(/\["src\/util\.js","1\/3","33\.3","3-4"\]/u),
  );
  check(
    "diff coverage counted the changed line that did not run",
    result(/Diff coverage against main: 0\.0% \(0\/1\) of the changed lines ran/u),
  );
  check(
    "coverage.uncovered marked the missed lines in their source",
    result(/3 ! {3}if \(n > 10\) return 10;/u),
  );
  shot("coverage-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "coverage", "");
  const listed = await view(client);
  check(
    "/coverage shows the bars, the file table, the pickers and the Run button",
    listed.includes('"kind":"progress"') &&
      listed.includes("Lines 57.1% (4/7)") &&
      listed.includes('"kind":"table"') &&
      listed.includes("pick:0") &&
      listed.includes('"nodeId":"run"'),
  );
  check("the diff section lists the changed file", listed.includes("Changed since main"));
  shot("coverage-2-panel.png", { rows: 90 });

  await viewAction(
    client,
    await until("the first file button", () => findAction(client, "coverage", /^pick:0$/u)),
    { kind: "press" },
  );
  await until("the file's missed lines", async () =>
    (await view(client)).includes("client:insert:Write tests that cover lines 3-4 of src/util.js"),
  );
  check(
    "the pressed file shows its missed lines as code and the ask button carries the lines",
    (await view(client)).includes("if (n > 10) return 10;") &&
      (await view(client)).includes("Did not run: 3-4"),
  );
  shot("coverage-3-detail.png", { rows: 90 });

  await viewAction(client, await until("Run", () => findAction(client, "coverage", /^run$/u)), {
    kind: "press",
  });
  await until("the job to be named", async () =>
    (await view(client)).includes("in the Jobs tray as"),
  );
  await sleep(1500);
  await viewAction(
    client,
    await until("Refresh", () => findAction(client, "coverage", /^refresh$/u)),
    { kind: "press" },
  );
  await until("the new totals", async () => (await view(client)).includes("Lines 100.0% (7/7)"));
  check(
    "after the command ran and Refresh the new report's totals show",
    (await view(client)).includes("The coverage command finished."),
  );
  shot("coverage-4-after-run.png", { rows: 90 });
}
