import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

/**
 * The repository's own config can name programs (fsmonitor, textconv, pager); none may run.
 * Paths are literal: a conflicted file named `*` or `:(top)` must stage only itself.
 */
const SAFE = [
  "--no-pager",
  "--literal-pathspecs",
  "--no-optional-locks",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotepath=false",
];

/** Inherited GIT_* variables (GIT_DIR, GIT_EXTERNAL_DIFF, ...) would redirect or hijack the command. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_EDITOR: "true",
    LC_ALL: "C.UTF-8",
  };
}

const exec = promisify(execFile);

/** Runs one git subcommand with an argv array (never a shell) in `cwd`; resolves its stdout. */
export async function git(cwd: string, args: readonly string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", [...SAFE, ...args], {
      cwd,
      env: environment(),
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 4_000_000,
    });
    return stdout;
  } catch (error) {
    const { stderr, message } = error as { stderr?: string; message: string };
    throw new Error(
      /not a git repository/u.test(stderr ?? "")
        ? "This folder is not inside a git repository."
        : stderr?.trim().slice(0, 500) || `git ${args[0]} failed: ${message}`,
      { cause: error },
    );
  }
}

export interface Unmerged {
  /** Relative to the workspace. */
  readonly path: string;
  /** What `git status` says: UU, AA, DU, UD, AU, UA or DD. */
  readonly code: string;
}
const WORDS: Readonly<Record<string, string>> = {
  UU: "both modified",
  AA: "both added",
  DU: "deleted by us",
  UD: "deleted by them",
  AU: "added by us",
  UA: "added by them",
  DD: "deleted by both",
};
export const describe = (code: string): string => WORDS[code] ?? code;
/** Only these two leave markers in the file; the others are a delete or an add that git cannot merge. */
export const hasText = (code: string): boolean => code === "UU" || code === "AA";

/** The files `git status --porcelain` lists as unmerged, for the part of the repository under `cwd`. */
export async function unmerged(cwd: string): Promise<Unmerged[]> {
  const [status, prefix] = await Promise.all([
    git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]),
    git(cwd, ["rev-parse", "--show-prefix"]),
  ]);
  const under = prefix.trim();
  const found: Unmerged[] = [];
  const fields = status.split("\0");
  for (let at = 0; at < fields.length; at++) {
    const field = fields[at] ?? "";
    const code = field.slice(0, 2);
    // A rename or copy carries its source as one more field.
    if (code[0] === "R" || code[0] === "C") at++;
    if (field.length > 3 && code in WORDS && field.slice(3).startsWith(under))
      found.push({ path: field.slice(3 + under.length), code });
  }
  return found;
}

/** What the repository is in the middle of, if anything: it decides what “ours” means. */
export type Operation = "merge" | "rebase" | "cherry-pick" | "revert" | "none";
export async function operation(cwd: string): Promise<Operation> {
  const dir = (await git(cwd, ["rev-parse", "--absolute-git-dir"])).trim();
  const has = (name: string) => existsSync(isAbsolute(name) ? name : join(dir, name));
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  return "none";
}

/** Stages `path`, which tells git the conflict in it is resolved. */
export const markResolved = (cwd: string, path: string) => git(cwd, ["add", "--", path]);
