import { spawnSync } from "node:child_process";
import { basename, dirname, resolve } from "node:path";
import { matchesArgvPrefix } from "./command-deny.ts";
import { networkPath } from "./command-platform.ts";
import { commandName, gitArguments } from "./compound-command.ts";
import { safeGitSync } from "./safe-git.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

export interface GitGuardConfig {
  readonly enabled: boolean;
  /** Argv prefixes after `git` that skip the built-in refusals, e.g. `stash list`. */
  readonly allow: readonly string[];
  /** Argv prefixes after `git` that are always refused in a main checkout. */
  readonly deny: readonly string[];
}

const PROBE_MS = 5000;

/** Git's answer; undefined when it says no, null when it could not be asked. */
function git(cwd: string, args: readonly string[]): string | undefined | null {
  if (networkPath(cwd)) return null;
  try {
    const safe = safeGitSync(cwd, args);
    const run = spawnSync("git", safe.args, {
      cwd,
      encoding: "utf8",
      timeout: PROBE_MS,
      env: safe.env,
    });
    if (run.error) throw run.error;
    return run.status === 0 ? run.stdout : undefined;
  } catch (error) {
    // git or the folder is missing: the same answer as a probe that failed.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

/** `cwd`'s checkout: undefined outside a repository, else whether it is a linked worktree. */
function checkout(cwd: string): { linked: boolean } | undefined {
  const out = git(cwd, ["rev-parse", "--git-dir", "--git-common-dir"]);
  // The guard must not open because its probe was refused or cut short.
  if (out === null) return { linked: false };
  if (out === undefined) return undefined;
  const [dir, common] = out.trim().split("\n");
  if (dir === undefined || common === undefined) return undefined;
  try {
    return { linked: realPath(resolve(cwd, dir)) !== realPath(resolve(cwd, common)) };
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
  return typeof out !== "string" || out.trim() !== "";
}

/** Whether `arg` is the long option `name`, or an abbreviation of it, which git also accepts. */
function long(arg: string, name: string): boolean {
  const [option = ""] = arg.split("=", 1);
  return option.length > 2 && option.startsWith("--") && name.startsWith(option);
}

/** Whether `arg` is a short-option cluster with `letter`; after a letter in `valued` comes its value. */
function short(arg: string, letter: string, valued: string): boolean {
  if (!arg.startsWith("-") || arg.startsWith("--")) return false;
  for (const c of arg.slice(1)) {
    if (c === letter) return true;
    if (valued.includes(c)) return false;
  }
  return false;
}

/** Whether `git clean` only lists: `-e` and `--exclude` take a value, and the last word on it wins. */
function dryRun(args: readonly string[]): boolean {
  let dry = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--") break;
    if (long(arg, "--dry-run")) dry = true;
    else if (long(arg, "--no-dry-run")) dry = false;
    else if (long(arg, "--exclude")) i += arg.includes("=") ? 0 : 1;
    else if (short(arg, "n", "e")) dry = true;
    // `-fde x`: the value is the next word.
    if (/^-[^-e]*e$/u.test(arg)) i++;
  }
  return dry;
}

/** What the built-in guard protects: the command's name, and whether untracked files count as changes. */
function destructive(
  sub: string,
  args: readonly string[],
): { name: string; untracked: boolean } | undefined {
  const end = args.indexOf("--");
  const options = end < 0 ? args : args.slice(0, end);
  const flag = (name: string, letter?: string, valued = "") =>
    options.some((arg) => long(arg, name) || (letter !== undefined && short(arg, letter, valued)));
  switch (sub) {
    case "stash":
      return args[0] === "list" || args[0] === "show"
        ? undefined
        : {
            name: "git stash",
            untracked: flag("--include-untracked", "u", "m") || flag("--all", "a", "m"),
          };
    case "reset":
      if (flag("--hard")) return { name: "git reset --hard", untracked: false };
      return flag("--merge") ? { name: "git reset --merge", untracked: false } : undefined;
    case "clean":
      return dryRun(args) ? undefined : { name: "git clean", untracked: true };
    case "restore":
      // `-s` takes a tree, whose letters are not options.
      return flag("--staged", "S", "s") && !flag("--worktree", "W", "s")
        ? undefined
        : { name: "git restore", untracked: false };
    case "switch":
      return flag("--force", "f", "cC") || flag("--discard-changes")
        ? { name: "git switch --discard-changes", untracked: false }
        : undefined;
    case "rm":
      // Without `--force` git itself refuses to remove a changed file.
      return flag("--force", "f") && !dryRun(args)
        ? { name: "git rm --force", untracked: false }
        : undefined;
    case "read-tree":
      return flag("--reset") ? { name: "git read-tree --reset", untracked: false } : undefined;
    case "checkout-index":
      return flag("--force", "f")
        ? { name: "git checkout-index --force", untracked: false }
        : undefined;
    case "checkout":
      // `-b`/`-B` carry the changes to the new branch; every other form can overwrite them.
      return (args[0] === "-b" || args[0] === "-B") && end < 0 && !flag("--force", "f", "bB")
        ? undefined
        : { name: "git checkout", untracked: false };
    default:
      return undefined;
  }
}

/**
 * The folders whose checkout a command acts on: where `-C` puts it, and whatever `--work-tree` and
 * `--git-dir` name from there, since the first loses files and the second its index and branch.
 */
function targets(cwd: string, dir: string | undefined, globals: readonly string[]): string[] {
  const where = dir === undefined ? cwd : resolve(cwd, dir);
  const found = [where];
  for (const [i, arg] of globals.entries()) {
    const [option, ...attached] = arg.split("=");
    if (option !== "--git-dir" && option !== "--work-tree") continue;
    const value = attached.length > 0 ? attached.join("=") : (globals[i + 1] ?? "");
    const path = resolve(where, value);
    found.push(option === "--git-dir" && basename(path) === ".git" ? dirname(path) : path);
  }
  return found;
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
    if (head === undefined || commandName(head) !== "git") continue;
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
    // Look at each checkout the command will act on, which need not be the one it runs in.
    for (const where of targets(cwd, dir, tail.slice(0, tail.length - rest.length))) {
      const state = checkout(where);
      if (state === undefined || state.linked) continue;
      if (denied)
        return `"${risky.name}" is on the git guard deny list for the main checkout. Work in a linked worktree instead.`;
      if (dirty(where, risky.untracked))
        return `${risky.name} would discard uncommitted changes in the main checkout. Commit or stash them yourself, or work in a linked worktree.`;
    }
  }
  return undefined;
}
