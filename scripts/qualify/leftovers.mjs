// Isolated child work a crashed runtime left behind: a git workspace, a child worktree with an edit
// and a new file in the runtime's worktree directory, the runtime killed and started again; the
// card above the composer offers Apply or Discard.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, sleep } from "./lib.mjs";

export const scripts = {};

const git = (cwd, ...args) => {
  const done = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
};

export async function leftovers({ run, out, log }) {
  const { workspace } = run;
  git(workspace, "init", "-q");
  git(workspace, "config", "user.email", "qualify@example.com");
  git(workspace, "config", "user.name", "qualify");
  writeFileSync(join(workspace, "app.ts"), "export const answer = 41;\n");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-q", "-m", "start");
  const tree = join(run.state, "worktrees", "00000000-leftover");
  mkdirSync(join(run.state, "worktrees"), { recursive: true });
  git(workspace, "worktree", "add", "--quiet", "-b", "sypi/child-00000000", tree, "HEAD");
  writeFileSync(join(tree, "app.ts"), "export const answer = 42;\n");
  writeFileSync(join(tree, "notes.md"), "The child found the answer.\n");
  await run.restart();
  await sleep(1500);
  log(
    capture(run, join(out, "leftovers-150.png"), {
      settle: 4,
      cols: 150,
      rows: 40,
      cellsOnly: true,
    }),
  );
  log(
    capture(run, join(out, "leftovers-80.png"), { settle: 4, cols: 80, rows: 36, cellsOnly: true }),
  );
}
