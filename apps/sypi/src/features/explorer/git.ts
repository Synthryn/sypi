import { execFile } from "node:child_process";
import { safeGit } from "../../../../../packages/runtime/src/commands/safe-git.ts";

const LIMITS = { timeout: 5000, maxBuffer: 32 * 1024 * 1024 } as const;

/** Runs git in `cwd`; `undefined` when git is missing, the folder is no repository or it takes too long. */
async function git(cwd: string, args: readonly string[], input = ""): Promise<Buffer | undefined> {
  const safe = await safeGit(cwd, ["-c", "core.quotepath=off", ...args]).catch(() => undefined);
  if (safe === undefined) return undefined;
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      safe.args,
      { cwd, ...LIMITS, encoding: "buffer", env: safe.env },
      (error, stdout) => {
        // `check-ignore` exits 1 when nothing was ignored: that is an answer, not a failure.
        const status = (error as { code?: unknown } | null)?.code;
        resolve(error === null || status === 1 ? stdout : undefined);
      },
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(input);
  });
}

const split = (out: Buffer | undefined): string[] | undefined =>
  out
    ?.toString("utf8")
    .split("\0")
    .filter((part) => part !== "");

function letterOf(x: string, y: string): string {
  if (x === "?" || y === "?") return "?";
  if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) return "U";
  if (x === "A") return "A";
  if (x === "R" || y === "R") return "R";
  if (x === "D" || y === "D") return "D";
  return "M";
}

/** The folders above `paths`, for a closed folder to say something changed inside. */
export function foldersAbove(paths: Iterable<string>): Set<string> {
  const folders = new Set<string>();
  for (const path of paths)
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1))
      folders.add(path.slice(0, slash));
  return folders;
}

export interface Repo {
  /** Workspace-relative path to marker letter. */
  readonly marks: ReadonlyMap<string, string>;
  /** Folders that hold a marked path. */
  readonly dirty: ReadonlySet<string>;
  /** `git status` failed or took too long: still a repository, so ignore rules hold, without markers. */
  readonly unknown: boolean;
}

/** The working tree's changes as the workspace sees them; `undefined` outside a git repository. */
export async function repoStatus(workspace: string): Promise<Repo | undefined> {
  const [inside, prefix = ""] =
    (await git(workspace, ["rev-parse", "--is-inside-work-tree", "--show-prefix"]))
      ?.toString("utf8")
      .split("\n") ?? [];
  if (inside !== "true") return undefined;
  const entries = split(
    await git(workspace, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
  );
  if (entries === undefined) return { marks: new Map(), dirty: new Set(), unknown: true };
  const marks = new Map<string, string>();
  for (let at = 0; at < entries.length; at++) {
    const entry = entries[at] as string;
    const [x = " ", y = " "] = [entry[0], entry[1]];
    // A rename lists its old name as the next entry.
    if (x === "R" || x === "C") at++;
    const full = entry.slice(3).replace(/\/$/u, "");
    if (!full.startsWith(prefix)) continue;
    const path = full.slice(prefix.length);
    if (path !== "") marks.set(path, letterOf(x, y));
  }
  return { marks, dirty: foldersAbove(marks.keys()), unknown: false };
}

/** Of `paths` (a folder ends in `/`), the ones git ignores; `undefined` when git cannot say. */
export async function ignoredBy(
  workspace: string,
  paths: readonly string[],
): Promise<ReadonlySet<string> | undefined> {
  if (paths.length === 0) return new Set();
  const out = split(
    await git(workspace, ["check-ignore", "-z", "--stdin"], `${paths.join("\0")}\0`),
  );
  return out === undefined ? undefined : new Set(out);
}

/** Every tracked and untracked file that is not ignored, as workspace-relative paths. */
export async function listedFiles(workspace: string): Promise<string[] | undefined> {
  // `-t` tags every entry "X path"; a deleted file is listed as cached and again as removed (R).
  const listed = split(
    await git(workspace, [
      "ls-files",
      "-z",
      "-t",
      "--cached",
      "--others",
      "--deleted",
      "--exclude-standard",
    ]),
  );
  const gone = new Set(listed?.filter((entry) => entry.startsWith("R ")).map((e) => e.slice(2)));
  return listed?.map((entry) => entry.slice(2)).filter((path) => !gone.has(path));
}
