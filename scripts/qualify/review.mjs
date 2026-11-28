// review end to end: /review collects the uncommitted diff of a small git project, the child role (bound
// to the profile model) answers with findings, the panel groups them by severity with a patch as a
// diff; Open shows the code, Apply writes the patch (and is refused for a file edited since the review),
// Dismiss removes a finding. Nothing is written before Apply.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sleep,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const FINDINGS = [
  {
    severity: "high",
    category: "bugs",
    file: "src/calc.ts",
    line: 2,
    title: "Division by zero",
    explanation: "ratio divides by zero, so every result is Infinity.",
    old: "return total / 0;",
    new: "return count === 0 ? 0 : total / count;",
  },
  {
    severity: "low",
    category: "tests",
    file: "src/calc.ts",
    line: 1,
    title: "No test covers ratio",
    explanation: "Add a test for an empty list and for a normal one.",
  },
];

/** What the scripted model answers: the child role's task is recognised by its opening line. */
export const scripts = {
  "Review these code changes": { steps: [{ text: JSON.stringify(FINDINGS) }] },
};

/** The newest /review panel as one string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "review",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function review({ run, out, model, log }) {
  const workspace = run.workspace;
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=q",
        "-c",
        "user.email=q@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: workspace, stdio: "pipe" },
    );
  mkdirSync(join(workspace, "src"), { recursive: true });
  const file = join(workspace, "src/calc.ts");
  writeFileSync(file, "export const count = 0;\nexport const total = 0;\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  writeFileSync(
    file,
    "export function ratio(total: number, count: number) {\n  return total / 0;\n}\n",
  );
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "review");
  await sleep(1500);
  const shot = (name, options) => log(capture(run, join(out, name), options));
  const press = async (pattern) =>
    viewAction(client, await findAction(client, "review", pattern), { kind: "press" });

  await pluginCommand(client, "review", "");
  await until("the findings", async () => (await panel(client)).includes("Division by zero"));
  shot("review-1-findings.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  const text = await panel(client);
  check(
    "findings are grouped by severity under a summary",
    text.includes("2 findings: 1 high, 1 low") &&
      text.indexOf("High (1)") < text.indexOf("Low (1)"),
  );
  check(
    "the patch is shown as a diff",
    text.includes("- return total / 0;") && text.includes("+ return count === 0"),
  );
  check("nothing was written before Apply", readFileSync(file, "utf8").includes("total / 0"));

  await press(/^open:f1$/u);
  await until("the code", async () => (await panel(client)).includes("return total / 0;"));
  await press(/^apply:f1$/u);
  await until("the patch applied", async () => (await panel(client)).includes("(applied)"));
  shot("review-2-applied.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  check(
    "Apply wrote the suggestion",
    readFileSync(file, "utf8").includes("return count === 0 ? 0 : total / count;"),
  );

  await press(/^dismiss:f2$/u);
  await until("the dismissal", async () => !(await panel(client)).includes("finding:f2"));
  check("Dismiss left one finding", (await panel(client)).includes("1 finding: 1 high"));
}
