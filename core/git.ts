/**
 * sypi-core/git — read-only queries against a project repository, over an
 * injected command runner so nothing here depends on how the caller spawns
 * processes. Every function is a question; none of them mutate a repository.
 */

/** The subset of a spawn result these queries read. */
export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

/** Runs one command and resolves with its result — never throws on non-zero. */
export type CommandRunner = (command: string, args: string[]) => Promise<CommandResult>;

/** Invoke git against `cwd`, whatever the caller's own working directory is. */
export function gitIn(run: CommandRunner, cwd: string): (args: string[]) => Promise<CommandResult> {
  return (args) => run("git", ["-C", cwd, ...args]);
}

export async function isGitRepo(run: CommandRunner, cwd: string): Promise<boolean> {
  const inside = await gitIn(run, cwd)(["rev-parse", "--is-inside-work-tree"]);
  return inside.code === 0 && inside.stdout.trim() === "true";
}

/** Checked-out branch name, or undefined on a detached HEAD or a failed call. */
export async function currentBranch(run: CommandRunner, cwd: string): Promise<string | undefined> {
  const head = await gitIn(run, cwd)(["rev-parse", "--abbrev-ref", "HEAD"]);
  if (head.code !== 0) return undefined;
  const name = head.stdout.trim();
  return name === "" ? undefined : name;
}

/** The repo's default branch: `origin/HEAD` if set, else a local main/master. */
export async function defaultBaseBranch(
  run: CommandRunner,
  cwd: string,
): Promise<string | undefined> {
  const git = gitIn(run, cwd);
  const originHead = await git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (originHead.code === 0) {
    const short = originHead.stdout.trim().replace(/^refs\/remotes\//, "");
    if (short !== "") return short;
  }
  for (const name of ["main", "master"]) {
    const verify = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
    if (verify.code === 0) return name;
  }
  return undefined;
}

export async function refExists(run: CommandRunner, cwd: string, ref: string): Promise<boolean> {
  const parsed = await gitIn(run, cwd)(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return parsed.code === 0;
}

/** Local branches, most-recently-committed first, with the current one hoisted to the front. */
export async function listBranches(
  run: CommandRunner,
  cwd: string,
): Promise<{ branches: string[]; current: string | undefined }> {
  const current = await currentBranch(run, cwd);
  const git = gitIn(run, cwd);
  const listed = await git(["branch", "--sort=-committerdate", "--format=%(refname:short)"]);
  if (listed.code !== 0) return { branches: [], current };
  const names = listed.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("("));
  const branches =
    current !== undefined && names.includes(current)
      ? [current, ...names.filter((name) => name !== current)]
      : names;
  return { branches, current };
}
