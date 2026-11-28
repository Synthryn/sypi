// regex-lab end to end on the real runtime: the model tests a version pattern (matches with groups),
// explains a dated pattern token by token, and tries a catastrophic pattern (stopped by the time guard,
// not a hung turn, with its ReDoS warning); `/regex` opens the panel on a workspace file, a typed
// replacement shows a diff, and Apply writes the file through an approved workspace.write.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const SOURCE =
  "export const a = 1; // TODO document\nexport const b = 2; // TODO test\nexport const c = 3;\n";
const DATED = String.raw`^(?<year>\d{4})-(?<month>\d\d)$`;
const REDOS = String.raw`^(a+)+$`;

export const scripts = {
  "test the version pattern": {
    steps: [
      {
        tool: "regex.test",
        args: {
          pattern: String.raw`(\d+)\.(\d+)\.(\d+)`,
          flags: "g",
          text: "upgrade 1.2.3 and 10.0.1",
        },
      },
    ],
    final: "Two versions match.",
  },
  "explain the dated pattern": {
    steps: [{ tool: "regex.explain", args: { pattern: DATED } }],
    final: "Explained.",
  },
  "try the catastrophic pattern": {
    steps: [{ tool: "regex.test", args: { pattern: REDOS, text: `${"a".repeat(45)}!` } }],
    final: "It was stopped.",
  },
};

/** The newest /regex panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const shown = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "regex-lab",
  );
  return JSON.stringify(shown.at(-1)?.delivery.view.root ?? "");
}

const type = async (client, nodeId, text) =>
  viewAction(
    client,
    await until(`the ${nodeId} field`, () =>
      findAction(client, "regex-lab", new RegExp(`^${nodeId}$`, "u")),
    ),
    { kind: "input", text },
  );

export async function regexLab({ run, out, model, log }) {
  mkdirSync(join(run.workspace, "src"), { recursive: true });
  writeFileSync(join(run.workspace, "src", "app.ts"), SOURCE);
  // The panel scrolls past its default height; the captures show all of it.
  appendFileSync(
    join(run.home, "config", "settings.toml"),
    "[pluginViews]\nmaxRows = 70\nmaxShare = 100\n",
  );
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "regex-lab");
  const stop = autoApprove(client);
  const shot = (name, options = {}) =>
    log(
      capture(run, join(out, name), {
        settle: 4,
        rows: 60,
        cellsOnly: true,
        timeout: 30,
        ...options,
      }),
    );

  for (const prompt of [
    "test the version pattern",
    "explain the dated pattern",
    "try the catastrophic pattern",
  ])
    await sendMessage(client, `please ${prompt}`);
  const results = (await transcript(client)).flatMap((entry) => {
    try {
      return entry.kind === "tool" ? [JSON.parse(entry.content)] : [];
    } catch {
      return [];
    }
  });
  check(
    "regex.test returned both versions with their three groups",
    results.some(
      (r) =>
        r.type === "regex-test" &&
        r.matchCount === 2 &&
        r.matches?.[1]?.text === "10.0.1" &&
        r.matches[1].groups?.map((g) => g.text).join() === "10,0,1",
    ),
  );
  check(
    "regex.explain named the groups and described the tokens",
    results.some(
      (r) =>
        r.type === "regex-explain" &&
        r.groups?.map((g) => g.name).join() === "year,month" &&
        r.parts?.some((t) => t.text === "(?<year>" && /named “year”/u.test(t.meaning)),
    ),
  );
  check(
    "the catastrophic pattern came back timed out with its warning, and the turn went on",
    results.some(
      (r) =>
        r.type === "regex-test" &&
        r.timedOut === true &&
        r.ok === false &&
        r.risk?.some((risk) => risk.level === "high"),
    ),
  );
  shot("regex-lab-1-transcript.png", { rows: 90 });

  await pluginCommand(client, "regex", "/TODO/g");
  await type(client, "file", "src/app.ts");
  await until("the matches of the file", async () => (await panel(client)).includes('"TODO"'));
  await type(client, "replacement", "DONE");
  await until("the replace diff", async () => (await panel(client)).includes('"kind":"diff"'));
  check(
    "the panel shows the matches table and the diff against the file",
    (await panel(client)).includes('"kind":"table"') &&
      (await panel(client)).includes("+export const a = 1; // DONE document"),
  );
  shot("regex-lab-2-panel.png", { rows: 70 });

  await viewAction(
    client,
    await until("the apply button", () => findAction(client, "regex-lab", /^apply$/u)),
    { kind: "press" },
  );
  const written = await until("the applied file", () => {
    const text = readFileSync(join(run.workspace, "src", "app.ts"), "utf8");
    return text.includes("DONE") ? text : undefined;
  });
  check(
    "Apply wrote the replaced file through an approved write",
    written === SOURCE.replaceAll("TODO", "DONE"),
  );

  await type(client, "file", "");
  await type(client, "pattern", REDOS);
  await type(client, "sample", `${"a".repeat(45)}!`);
  await until("the timeout", async () => (await panel(client)).includes("Timed out"));
  check(
    "the panel shows the stopped run with the ReDoS warning",
    (await panel(client)).includes("ReDoS risk: high") &&
      (await panel(client)).includes("Warning (high): Nested repeat"),
  );
  shot("regex-lab-3-redos.png", { rows: 50 });
  stop();
}
