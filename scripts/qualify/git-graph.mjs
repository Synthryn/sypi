// git-graph end to end on the real runtime with a real repository (a merge, a tag, a rename, a branch that
// conflicts): the model reads the graph; /graph draws it as a picture in the plugin's data folder with the
// commits to choose from; choosing one opens its files and a diff; a new branch is made from the panel; the
// rows setting changes how many commits show; `/graph cherry-pick` and the model's `git.graph.apply` change the
// repository only through the tool's approval, as host jobs; a conflict is undone.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

export const scripts = {
  "show the graph": {
    steps: [{ tool: "git.graph", args: { limit: 20 } }],
    final: "That is the history.",
  },
  "check out feature": {
    steps: [{ tool: "git.graph.apply", args: { action: "checkout", commit: "feature" } }],
    final: "Checked out.",
  },
};

/** The newest /graph panel as its node tree. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "graph",
  );
  return views.at(-1)?.delivery.view.root ?? { children: [] };
}
const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
const find = async (client, id) => walk(await panel(client)).find((node) => node.nodeId === id);

export async function gitGraph({ run, out, model, log }) {
  const git = (args, who = "alice", hour = 0) => {
    const when = `${1_700_000_000 + hour * 3600} +0000`;
    const ran = spawnSync("git", args, {
      cwd: run.workspace,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: run.workspace,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_AUTHOR_NAME: who,
        GIT_AUTHOR_EMAIL: `${who}@example.test`,
        GIT_COMMITTER_NAME: who,
        GIT_COMMITTER_EMAIL: `${who}@example.test`,
        GIT_AUTHOR_DATE: when,
        GIT_COMMITTER_DATE: when,
      },
    });
    if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
    return ran.stdout.trim();
  };
  const commit = (hour, who, message, files) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(run.workspace, name, ".."), { recursive: true });
      writeFileSync(join(run.workspace, name), text);
    }
    git(["add", "-A"], who, hour);
    git(["commit", "-q", "-m", message], who, hour);
    return git(["rev-parse", "HEAD"]);
  };
  git(["init", "-q", "-b", "main"]);
  commit(0, "alice", "Add a", { "a.txt": "one\ntwo\nthree\n" });
  git(["branch", "clash"]);
  const adds = commit(1, "alice", "Add b", {
    "a.txt": "one\nTWO\nthree\n",
    "src/b.ts": "export const b = 1;\n",
  });
  git(["tag", "v1"], "alice", 1);
  git(["switch", "-q", "-c", "feature"], "alice", 1);
  const start = commit(2, "bob", "Start f", { "f.txt": "f1\n" });
  commit(3, "bob", "Grow f", { "f.txt": "f1\nf2\n" });
  git(["switch", "-q", "main"], "alice", 3);
  commit(4, "alice", "Change b", { "src/b.ts": "export const b = 2;\n" });
  git(["merge", "--no-ff", "-q", "-m", "Merge feature", "feature"], "alice", 5);
  const second = commit(6, "alice", "Edit c", { "c.txt": "c\n" });
  git(["switch", "-q", "clash"], "alice", 7);
  commit(7, "carol", "Edit a elsewhere", { "a.txt": "one\ntwo\nCLASH\n" });
  git(["switch", "-q", "main"], "alice", 7);
  const head = (branch) => git(["rev-parse", branch]);
  const branch = () => git(["branch", "--show-current"]);

  const data = join(run.state, "data", "git-graph", "graph");
  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "git-graph");
  const { peer, profileId } = client;
  const configure = async (value) => {
    await peer.openProfileEditor(profileId);
    const guard = peer.getProfileEditorState(profileId)?.guard;
    await peer.setPluginSettings(
      profileId,
      [{ origin: "local:sypi-git-graph", packageId: "git-graph", value }],
      guard,
    );
    await peer.saveProfileEditor(profileId, peer.getProfileEditorState(profileId)?.guard);
    await sleep(1500);
  };
  await configure({ rows: 6 });
  const shot = (name, options = {}) =>
    log(capture(run, join(out, name), { settle: 4, rows: 70, cols: 130, timeout: 25, ...options }));
  const stop = autoApprove(client);
  const results = async () =>
    (await transcript(client))
      .filter((entry) => entry.kind === "tool")
      .map((entry) => entry.content.replaceAll("\\", ""));

  await sendMessage(client, "please show the graph");
  const read = (await results())[0] ?? "";
  check(
    "git.graph returned one line per commit with the merge glyph, the tag and the author",
    read.includes("Merge feature") &&
      read.includes("(tag: v1)") &&
      read.includes("◉") &&
      read.includes("bob") &&
      /"count":\s*8/u.test(read),
  );
  shot("git-graph-1-transcript.png");

  await pluginCommand(client, "graph", "");
  const image = await find(client, "image");
  check("/graph draws the graph as a picture", image !== undefined);
  const file = image?.path ?? "";
  const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  check(
    "the picture is a 960 px wide PNG in the plugin's data folder",
    file.startsWith(data) &&
      bytes.subarray(1, 4).toString() === "PNG" &&
      bytes.readUInt32BE(16) === 960,
  );
  const commits = (await find(client, "commit"))?.options ?? [];
  check(
    "the panel lists the commits to choose from, 6 to a page by the setting",
    commits.length === 6,
  );
  shot("git-graph-2-panel.png", { rows: 80 });

  await viewAction(
    client,
    await until("the commit choice", () => findAction(client, "graph", /^commit$/u)),
    {
      kind: "choice",
      optionId: second,
    },
  );
  await until("the commit's detail", async () => (await find(client, "detail")) !== undefined);
  check(
    "choosing a commit opens its files and the diff of the first",
    JSON.stringify(await panel(client)).includes("c.txt") &&
      (await find(client, "diff")) !== undefined,
  );
  shot("git-graph-3-detail.png", { rows: 80 });

  await viewAction(
    client,
    await until("the new branch box", () => findAction(client, "graph", /^newbranch$/u)),
    {
      kind: "input",
      text: "from-edit-c",
    },
  );
  await until("the new branch", async () => head("from-edit-c") === second);
  check("a new branch was made at the open commit and HEAD stayed on main", branch() === "main");

  await configure({ rows: 3 });
  await pluginCommand(client, "graph", "");
  check(
    "the rows setting narrows the page to 3 commits",
    await until(
      "three commits",
      async () => ((await find(client, "commit"))?.options ?? []).length === 3,
    ),
  );
  const kept = existsSync(data) ? readdirSync(data).length : 0;
  check("pictures are kept in the data folder, a few at most", kept >= 1 && kept <= 4);

  git(["switch", "-q", "clash"]);
  await pluginCommand(client, "graph", `cherry-pick ${start}`);
  await until(
    "the cherry-pick",
    async () => git(["log", "-1", "--format=%s"]) === "Start f",
    60000,
  );
  check("/graph cherry-pick ran through the approved tool and added the commit", true);
  await until("its result in the conversation", async () =>
    (await transcript(client)).some((entry) =>
      /cherry-pick .*: done/u.test(entry.content ?? entry.text ?? ""),
    ),
  );

  const before = head("clash");
  await pluginCommand(client, "graph", `cherry-pick ${adds}`);
  await until("the conflict result", async () =>
    (await transcript(client)).some((entry) =>
      /stopped by a conflict and undone/u.test(entry.content ?? entry.text ?? ""),
    ),
  );
  check(
    "a conflicting cherry-pick was undone: same HEAD, clean tree",
    head("clash") === before && git(["status", "--porcelain"]) === "",
  );

  git(["switch", "-q", "main"]);
  await sendMessage(client, "please check out feature");
  check("the model's git.graph.apply checked out feature", branch() === "feature");
  shot("git-graph-4-after.png", { rows: 80 });
  stop();
}
