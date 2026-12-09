import { readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { settings } from "./config.ts";
import { git, GitError, run } from "./git.ts";

const USAGE =
  "Use /wt to list worktrees, /wt new <branch> [base] to create one beside this repository, or /wt rm <branch>.";
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/u;

/**
 * The repository the package works in. Inside a repository that is the folder itself; from a
 * parent folder holding exactly one repository it is that child, and holding several it refuses.
 */
export async function repoFor(workspace: string): Promise<string> {
  if (!settings().childRepoDiscovery) return workspace;
  if ((await run(workspace, ["rev-parse", "--git-dir"])).code === 0) return workspace;
  let names: string[];
  try {
    names = readdirSync(workspace, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .toSorted();
  } catch {
    return workspace;
  }
  const children: string[] = [];
  for (const name of names) {
    const child = join(workspace, name);
    // A child counts only when it is its own repository root, not a plain folder inside another.
    const top = await run(child, ["rev-parse", "--show-toplevel"]);
    if (top.code === 0 && resolve(top.stdout.trim()) === resolve(child)) children.push(name);
  }
  const [only] = children;
  if (only === undefined) return workspace;
  if (children.length > 1)
    throw new GitError(
      `This folder holds several git repositories (${children.slice(0, 6).join(", ")}${children.length > 6 ? ", …" : ""}). Start in one of them.`,
    );
  return join(workspace, only);
}

interface Tree {
  readonly path: string;
  readonly branch: string;
}
function parse(porcelain: string): Tree[] {
  return porcelain
    .split("\n\n")
    .map((block) => {
      const lines = block.trim().split("\n");
      const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
      const ref = lines.find((line) => line.startsWith("branch "))?.slice(7);
      return path === undefined
        ? undefined
        : { path, branch: ref?.replace(/^refs\/heads\//u, "") ?? "(detached)" };
    })
    .filter((tree): tree is Tree => tree !== undefined);
}
const folder = (branch: string) => branch.replaceAll("/", "-");

/** `/wt [new <branch> [base] | rm <branch>]`: parallel checkouts of this repository, as siblings of it. */
export async function worktreeCommand(repo: string, said: string): Promise<string> {
  const [verb = "list", name, base, ...rest] = said.trim().split(/\s+/u).filter(Boolean);
  const { stdout } = await git(repo, ["worktree", "list", "--porcelain"]);
  const trees = parse(stdout);
  const main = trees[0];
  if (!main) throw new GitError("No worktrees found.");
  if (verb === "list" || verb === "ls") {
    if (name !== undefined) throw new GitError(USAGE);
    return trees.map((tree) => `${tree.branch}  ${tree.path}`).join("\n");
  }
  if (rest.length > 0 || name === undefined || !BRANCH.test(name) || name.endsWith(".lock"))
    throw new GitError(USAGE);
  if (base !== undefined && !BRANCH.test(base)) throw new GitError(USAGE);
  const target = join(dirname(main.path), `${basename(main.path)}-wt`, folder(name));
  if (verb === "new" || verb === "add") {
    const exists =
      (await run(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).code === 0;
    // An existing branch is checked out as it is; a new one starts at `base` (default: HEAD).
    const args = exists
      ? ["worktree", "add", target, name]
      : ["worktree", "add", "-b", name, target, ...(base === undefined ? [] : [base])];
    await git(repo, args, { timeoutMs: 60_000 });
    return `Created ${name} at ${target}. Start sypi there to work in parallel.`;
  }
  if (verb === "rm" || verb === "remove") {
    const tree = trees.find((entry) => entry.branch === name);
    if (!tree || tree === main) throw new GitError(`No linked worktree for branch ${name}.`);
    // No --force: git refuses a dirty or locked worktree, and the branch itself is kept.
    await git(repo, ["worktree", "remove", tree.path]);
    return `Removed the worktree of ${name} (${tree.path}); the branch is kept.`;
  }
  throw new GitError(USAGE);
}
