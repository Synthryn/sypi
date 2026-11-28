// release-notes end to end: /release-notes reads a small git project's history (a tag, a pull request
// number, a breaking change), groups it offline, the notes-writer child role (bound to the profile
// model) polishes the wording, the panel previews the CHANGELOG.md edit as a diff and Write puts the
// section above the previous release. Nothing is written before Write; the range box re-drafts.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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

const POLISHED = {
  highlights: "Dark mode arrives and a start-up crash is gone.",
  entries: [
    { id: "e1", text: "Add a dark mode for the whole interface" },
    { id: "e2", text: "Fix a crash when starting with an empty config" },
    { id: "e3", text: "Remove the old --legacy flag" },
  ],
};

/** What the scripted model answers: the child role's task is recognised by its opening line. */
export const scripts = {
  "Polish these release notes": { steps: [{ text: JSON.stringify(POLISHED) }] },
};

/** The newest /release-notes panel as one string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "release-notes",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function releaseNotes({ run, out, model, log }) {
  const workspace = run.workspace;
  const identity = [
    "-c",
    "user.name=q",
    "-c",
    "user.email=q@example.com",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "tag.gpgsign=false",
  ];
  const git = (...args) =>
    execFileSync("git", [...identity, ...args], { cwd: workspace, stdio: "pipe" });
  const changelog = join(workspace, "CHANGELOG.md");
  let serial = 0;
  const commit = (subject, body) => {
    writeFileSync(join(workspace, "log.txt"), `change ${++serial}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", subject, ...(body ? ["-m", body] : []));
  };
  git("init", "-q", "-b", "main");
  writeFileSync(
    changelog,
    "# Changelog\n\n## 0.1.0 - 2026-01-10\n\n### Features\n\n- first release\n",
  );
  commit("feat: first release");
  git("tag", "v0.1.0");
  commit("feat(ui): dark mode (#9)");
  commit("fix: crash on start", "Closes #4");
  commit("feat!: drop the legacy flag", "BREAKING CHANGE: --legacy is removed, use --modern");
  commit("chore: bump deps");

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "release-notes");
  await sleep(1500);
  const shot = (name, options) => log(capture(run, join(out, name), options));
  const press = async (pattern) =>
    viewAction(client, await findAction(client, "release-notes", pattern), { kind: "press" });
  const status = async (text) => until(text, async () => (await panel(client)).includes(text));

  await pluginCommand(client, "release-notes", "");
  await status("Polished 3 of 3 entries.");
  shot("release-notes-1-draft.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  let text = await panel(client);
  check(
    "the draft is headed with the suggested next version (a breaking change before 1.0 is minor)",
    text.includes("## 0.2.0"),
  );
  check(
    "the version suggestion names the cause and the base",
    text.includes("minor bump suggested") && text.includes("0.2.0 (from 0.1.0)"),
  );
  check(
    "the writer's wording is in, with scope and pull request kept",
    text.includes("**ui:** Add a dark mode for the whole interface (#9)") &&
      text.includes("Dark mode arrives and a start-up crash is gone."),
  );
  check(
    "the breaking change leads, with its migration note",
    text.indexOf("Breaking changes") < text.indexOf("Features") &&
      text.includes("--legacy is removed, use --modern"),
  );
  check("the chore is not listed", !text.includes("bump deps"));
  check(
    "the preview diff adds the section above the previous release",
    text.includes("+## 0.2.0") && text.includes("## 0.1.0"),
  );
  check("nothing was written before Write", !readFileSync(changelog, "utf8").includes("0.2.0"));

  await press(/^offline$/u);
  await status("(offline draft)");
  text = await panel(client);
  check(
    "the offline draft keeps the commit wording",
    text.includes("- **ui:** dark mode (#9)") && !text.includes("Add a dark mode"),
  );

  await press(/^write$/u);
  await until("the changelog written", async () =>
    readFileSync(changelog, "utf8").includes("## 0.2.0"),
  );
  const file = readFileSync(changelog, "utf8");
  shot("release-notes-2-written.png", { settle: 3, rows: 60, cellsOnly: true, timeout: 30 });
  check(
    "Write put the section above 0.1.0 and kept the rest",
    file.startsWith("# Changelog\n\n## 0.2.0") &&
      file.indexOf("## 0.2.0") < file.indexOf("## 0.1.0") &&
      file.includes("- first release"),
  );
  check("the offline wording was written, as shown", file.includes("- **ui:** dark mode (#9)"));
  await status("already holds these notes");

  await viewAction(
    client,
    await until("the range box", () => findAction(client, "release-notes", /^range$/u)),
    {
      kind: "input",
      text: "v0.1.0..HEAD~1",
    },
  );
  await status("v0.1.0..");
  text = await panel(client);
  check(
    "the range box re-drafts that range",
    text.includes("3 commits") && !text.includes("bump deps"),
  );
}
