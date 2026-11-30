// git commit splitting end to end on the real runtime with a real repository: /commit-split reads a
// working tree with two hunks of one source file, a manifest and its lockfile and a new file, the
// (scripted) model proposes commits, the panel shows them (hunks expanded, moved, merged), Commit all
// writes them in order, and a failing hook leaves the repository exactly as it was. Captured at desktop
// and phone size, dark and Paper.
import { spawnSync } from "node:child_process";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  SIZES,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const PLAN = {
  commits: [
    { type: "build", scope: "deps", subject: "add the yaml parser", units: ["u3", "u4"] },
    { type: "feat", scope: "greet", subject: "greet by name", units: ["u1"] },
    { type: "fix", scope: "greet", subject: "drop an unused constant", units: ["u2"] },
    { type: "docs", subject: "add a changelog", units: ["u0"] },
  ],
};
export const scripts = {
  "Split the working-tree changes": { steps: [{ text: JSON.stringify(PLAN) }] },
};

const SOURCE = Array.from({ length: 30 }, (_, i) => `export const line${i + 1} = ${i + 1};`);
const text = (lines) => `${lines.join("\n")}\n`;
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];

async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "commit",
  );
  return views.at(-1)?.delivery.view.root ?? { children: [] };
}
const find = async (client, id) => walk(await panel(client)).find((node) => node.nodeId === id);
const act = async (client, pattern, value) =>
  viewAction(
    client,
    await until(`the ${pattern} control`, () => findAction(client, "commit", pattern)),
    value,
  );

export async function gitSplit({ run, out, model, log }) {
  const git = (args) => {
    const ran = spawnSync("git", args, {
      cwd: run.workspace,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: run.workspace,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_AUTHOR_NAME: "ada",
        GIT_AUTHOR_EMAIL: "ada@example.test",
        GIT_COMMITTER_NAME: "ada",
        GIT_COMMITTER_EMAIL: "ada@example.test",
      },
    });
    return { status: ran.status, out: ran.stdout.trim() };
  };
  const put = (name, body) => writeFileSync(join(run.workspace, name), body);
  const head = () => git(["rev-parse", "HEAD"]).out;
  git(["init", "-q", "-b", "main"]);
  git(["config", "commit.gpgsign", "false"]);
  put("greet.ts", text(SOURCE));
  put("package.json", '{ "name": "demo" }\n');
  put("package-lock.json", '{ "lock": 0 }\n');
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "chore: start"]);
  const edited = SOURCE.map((line) =>
    line === SOURCE[1]
      ? `${line}\nexport const greeting = (name: string) => \`hi \${name}\`;`
      : line,
  ).filter((line) => line !== SOURCE[24]);
  put("greet.ts", text(edited));
  put("package.json", '{ "name": "demo", "dependencies": { "yaml": "^2.9.0" } }\n');
  put("package-lock.json", '{ "lock": 1, "yaml": "2.9.0" }\n');
  put("CHANGELOG.md", "# Changelog\n\n- greet by name\n");
  const before = git(["status", "--porcelain"]).out;

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "git");
  const shots = (name) => {
    const settings = join(run.home, "config", "settings.toml");
    const base = readFileSync(settings, "utf8");
    for (const theme of ["dark", "paper"]) {
      writeFileSync(settings, theme === "dark" ? base : `${base}[theme]\nid = "paper"\n`);
      for (const size of ["150x44", "45x60"])
        log(
          capture(run, join(out, `git-split-${name}-${theme}-${size}.png`), {
            settle: 4,
            ...SIZES[size],
          }),
        );
    }
    writeFileSync(settings, base);
  };

  await pluginCommand(client, "commit-split", "");
  const plan = await until("the proposed commits", () => find(client, "m3"));
  check(
    "the model's four commits are proposed and nothing is committed",
    plan.value.startsWith("docs:") && git(["rev-list", "--count", "HEAD"]).out === "1",
  );
  check(
    "the lockfile is shown with its manifest",
    (await find(client, "d0"))?.text.includes("package-lock.json"),
  );
  shots("1-plan");

  await act(client, /^a1$/u, { kind: "choice", optionId: "toggle" });
  check("hunks expand", (await find(client, "d1"))?.text.includes("@@"));
  await act(client, /^a3$/u, { kind: "choice", optionId: "up" });
  await act(client, /^a2$/u, { kind: "choice", optionId: "merge" });
  shots("2-edited");

  // A failing hook: the second commit is refused, everything is undone.
  const start = head();
  const index = readFileSync(join(run.workspace, ".git", "index"));
  const hook = join(run.workspace, ".git", "hooks", "commit-msg");
  writeFileSync(
    hook,
    "#!/bin/sh\ngrep -q 'greet' \"$1\" && { echo 'no greet commits today' >&2; exit 1; }\nexit 0\n",
  );
  chmodSync(hook, 0o755);
  await act(client, /^commitall$/u, { kind: "press" });
  await until("the refusal", async () =>
    (await find(client, "status"))?.text.includes("Nothing was kept"),
  );
  check(
    "a refusing hook undoes earlier commits and restores the index byte for byte",
    head() === start &&
      readFileSync(join(run.workspace, ".git", "index")).equals(index) &&
      git(["status", "--porcelain"]).out === before,
  );
  shots("3-refused");
  rmSync(hook);

  await act(client, /^commitall$/u, { kind: "press" });
  await until("the commits", async () =>
    (await find(client, "status"))?.text.startsWith("Committed 3"),
  );
  const subjects = git(["log", "--format=%s", "-3"]).out.split("\n");
  check(
    "Commit all wrote the edited plan in order",
    subjects.join("|") ===
      "fix(greet): drop an unused constant|feat(greet): greet by name|build(deps): add the yaml parser",
  );
  check("the tree is clean afterwards", git(["status", "--porcelain"]).out === "");
  shots("4-done");
}
