import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { matchesArgvPrefix } from "./command-deny.ts";
import { gitArguments } from "./compound-command.ts";

export interface GitGuardConfig {
  readonly enabled: boolean;
  /** Argv prefixes after `git` that skip the built-in refusals, e.g. `stash list`. */
  readonly allow: readonly string[];
  /** Argv prefixes after `git` that are always refused in a main checkout. */
  readonly deny: readonly string[];
}

const PROBE_MS = 5000;

function git(cwd: string, args: readonly string[]): string | undefined {
  const run = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    timeout: PROBE_MS,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return run.status === 0 ? run.stdout : undefined;
}

/** `cwd`'s checkout: undefined outside a repository, else whether it is a linked worktree. */
function checkout(cwd: string): { linked: boolean } | undefined {
  const out = git(cwd, ["rev-parse", "--git-dir", "--git-common-dir"]);
  if (out === undefined) return undefined;
  const [dir, common] = out.trim().split("\n");
  if (dir === undefined || common === undefined) return undefined;
  try {
    return { linked: realpathSync(resolve(cwd, dir)) !== realpathSync(resolve(cwd, common)) };
  } catch {
    return undefined;
  }
}

function dirty(cwd: string, untracked: boolean): boolean {
  const out = git(cwd, [
    "status",
    "--porcelain",
    `--untracked-files=${untracked ? "normal" : "no"}`,
  ]);
  // An unreadable status is treated as changes present: the guard must not open on a failed probe.
  return out === undefined || out.trim() !== "";
}

/** What the built-in guard protects: the command's name, and whether untracked files count as changes. */
function destructive(
  sub: string,
  args: readonly string[],
): { name: string; untracked: boolean } | undefined {
  const flag = (...names: string[]) => args.some((arg) => names.includes(arg));
  switch (sub) {
    case "stash":
      return args[0] === "list" || args[0] === "show"
        ? undefined
        : { name: "git stash", untracked: flag("-u", "--include-untracked", "-a", "--all") };
    case "reset":
      return flag("--hard") ? { name: "git reset --hard", untracked: false } : undefined;
    case "clean":
      return args.some((arg) => arg === "--dry-run" || /^-[a-z]*n/u.test(arg))
        ? undefined
        : { name: "git clean", untracked: true };
    case "restore":
      return flag("--staged", "-S") && !flag("--worktree", "-W")
        ? undefined
        : { name: "git restore", untracked: false };
    case "checkout":
      // `-b`/`-B` carry the changes to the new branch; every other form can overwrite them.
      return (args[0] === "-b" || args[0] === "-B") && !flag("--", "-f", "--force")
        ? undefined
        : { name: "git checkout", untracked: false };
    default:
      return undefined;
  }
}

/**
 * Why a git command, or a shell script's, is refused in a main checkout: the guard protects the
 * working tree there, so a linked worktree, a repository-less folder, a clean tree and an allow-listed
 * command all pass. The deny list refuses its commands in a main checkout even when it is clean.
 * `pieces` come from `commandPieces`.
 */
export function gitGuardRefusal(
  pieces: readonly (readonly string[])[],
  cwd: string,
  config: GitGuardConfig,
): string | undefined {
  if (!config.enabled) return undefined;
  for (const piece of pieces) {
    const [head, ...tail] = piece;
    if (head === undefined || basename(head) !== "git") continue;
    const { dir, rest } = gitArguments(tail);
    const [sub, ...args] = rest;
    if (sub === undefined) continue;
    const listed = (patterns: readonly string[]) =>
      patterns.some((pattern) => matchesArgvPrefix(["git", ...rest], `git ${pattern}`));
    const denied = listed(config.deny);
    const risky = denied
      ? { name: `git ${rest.join(" ")}`, untracked: false }
      : listed(config.allow)
        ? undefined
        : destructive(sub, args);
    if (risky === undefined) continue;
    // `git -C dir` acts elsewhere: look at the checkout the command will act on.
    const where = dir === undefined ? cwd : resolve(cwd, dir);
    const state = checkout(where);
    if (state === undefined || state.linked) continue;
    if (denied)
      return `"${risky.name}" is on the git guard deny list for the main checkout. Work in a linked worktree instead.`;
    if (dirty(where, risky.untracked))
      return `${risky.name} would discard uncommitted changes in the main checkout. Commit or stash them yourself, or work in a linked worktree.`;
  }
  return undefined;
}
