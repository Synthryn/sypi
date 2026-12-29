import { readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { settings } from "./config.ts";
import { git, GitError, run } from "./git.ts";

const USAGE =
  "Use /wt to list worktrees, /wt new <branch> [base] to create one beside this repository, /wt move <branch> to carry your changes into one, or /wt rm <branch>.";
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
      // Git writes `/` on Windows too; `resolve` gives the system's spelling.
      return path === undefined
        ? undefined
        : { path: resolve(path), branch: ref?.replace(/^refs\/heads\//u, "") ?? "(detached)" };
    })
    .filter((tree): tree is Tree => tree !== undefined);
}
const folder = (branch: string) => branch.replaceAll("/", "-");

/**
 * `/wt move <branch>`: the uncommitted changes (staged state and untracked files included) go to a worktree of
 * `branch`, created at HEAD when the branch is new. An existing branch must sit at HEAD or hold no
 * worktree changes of its own, so applying the changes cannot conflict; the changes leave this checkout
 * only once the apply succeeded.
 */
export async function moveToWorktree(
  repo: string,
  branch: string,
): Promise<{ text: string; path: string }> {
  if (!BRANCH.test(branch) || branch.endsWith(".lock")) throw new GitError(USAGE);
  const { stdout } = await git(repo, ["worktree", "list", "--porcelain"]);
  const trees = parse(stdout);
  const main = trees[0];
  if (!main) throw new GitError("No worktrees found.");
  const here = trees.find((tree) => resolve(tree.path) === resolve(repo)) ?? main;
  if (here.branch === branch) throw new GitError(`This checkout is already on ${branch}.`);
  const head = (await git(repo, ["rev-parse", "HEAD"])).stdout.trim();
  const dirty =
    (await git(repo, ["status", "--porcelain=v1", "--untracked-files=all"])).stdout !== "";
  const linked = trees.find((tree) => tree.branch === branch);
  const exists =
    (await run(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
  if (dirty && exists) {
    const tip = (await git(repo, ["rev-parse", `refs/heads/${branch}`])).stdout.trim();
    if (tip !== head)
      throw new GitError(
        `${branch} is not at this checkout's commit, so the changes could conflict. Pick a new branch name.`,
      );
  }
  if (linked && dirty) {
    const busy = await git(linked.path, ["status", "--porcelain=v1", "--untracked-files=all"]);
    if (busy.stdout !== "") throw new GitError(`The worktree of ${branch} has changes of its own.`);
  }
  const path =
    linked?.path ?? join(dirname(main.path), `${basename(main.path)}-wt`, folder(branch));
  const label = `sypi /wt move ${branch}`;
  if (dirty) await git(repo, ["stash", "push", "--include-untracked", "-m", label]);
  try {
    if (!linked)
      await git(
        repo,
        exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path],
        { timeoutMs: 60_000 },
      );
    if (dirty) await git(path, ["stash", "apply", "--index", "stash@{0}"]);
  } catch (error) {
    if (dirty) await run(repo, ["stash", "pop", "--index"]);
    throw error;
  }
  if (dirty) await git(repo, ["stash", "drop"]);
  return {
    text: `${dirty ? "Moved your changes" : "Prepared a worktree"} to ${branch} at ${path}.`,
    path,
  };
}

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
  if (verb === "move" && name !== undefined && base === undefined)
    return (await moveToWorktree(repo, name)).text;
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
