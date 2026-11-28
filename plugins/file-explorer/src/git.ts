import { execFileSync } from "node:child_process";

const LIMITS = { timeout: 5000, maxBuffer: 32 * 1024 * 1024 } as const;

/** Runs git in `cwd`; `undefined` when git is missing, the folder is no repository or it takes too long. */
function git(cwd: string, args: readonly string[], input?: string): Buffer | undefined {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd,
      ...(input === undefined ? {} : { input }),
      ...LIMITS,
      stdio: ["pipe", "pipe", "ignore"],
      // A read must not take the index lock a running agent's git command may want.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
  } catch (error) {
    // `check-ignore` exits 1 when nothing was ignored: that is an answer, not a failure.
    const failure = error as { status?: number; stdout?: Buffer };
    return failure.status === 1 && failure.stdout ? failure.stdout : undefined;
  }
}

const split = (out: Buffer | undefined): string[] | undefined =>
  out
    ?.toString("utf8")
    .split("\0")
    .filter((part) => part !== "");

/** The marker letter for git's two status columns. */
function letterOf(x: string, y: string): string {
  if (x === "?" || y === "?") return "?";
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "U";
  if (x === "A") return "A";
  if (x === "R" || y === "R") return "R";
  if (x === "D" || y === "D") return "D";
  return "M";
}

/** The folders above `paths`, for a closed folder to say something changed inside. */
export function changedFolders(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths)
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1))
      folders.add(path.slice(0, slash));
  return folders;
}

export interface Repo {
  /** Workspace-relative path to marker letter. */
  readonly marks: ReadonlyMap<string, string>;
  /** Folders that hold a marked path, so a closed folder can say something changed inside. */
  readonly dirty: ReadonlySet<string>;
}

/** The working tree's changes as the workspace sees them; `undefined` outside a git repository. */
export function repoStatus(workspace: string): Repo | undefined {
  const [inside, prefix = ""] =
    git(workspace, ["rev-parse", "--is-inside-work-tree", "--show-prefix"])
      ?.toString("utf8")
      .split("\n") ?? [];
  if (inside !== "true") return undefined;
  const entries = split(
    git(workspace, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
  );
  if (entries === undefined) return undefined;
  const marks = new Map<string, string>();
  for (let at = 0; at < entries.length; at++) {
    const entry = entries[at] as string;
    const [x = " ", y = " "] = [entry[0], entry[1]];
    // A rename lists its old name as the next entry.
    if (x === "R" || x === "C") at++;
    const full = entry.slice(3).replace(/\/$/u, "");
    if (!full.startsWith(prefix)) continue;
    const path = full.slice(prefix.length);
    if (path === "") continue;
    marks.set(path, letterOf(x, y));
  }
  return { marks, dirty: changedFolders(marks.keys()) };
}

/** Of `paths` (a folder ends in `/`), the ones git ignores; `undefined` when git cannot say. */
export function ignoredBy(
  workspace: string,
  paths: readonly string[],
): ReadonlySet<string> | undefined {
  if (paths.length === 0) return new Set();
  const out = split(git(workspace, ["check-ignore", "-z", "--stdin"], `${paths.join("\0")}\0`));
  return out === undefined ? undefined : new Set(out);
}

/** Every tracked and untracked file that is not ignored, as workspace-relative paths. */
export function listedFiles(workspace: string): string[] | undefined {
  return split(git(workspace, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]));
}
