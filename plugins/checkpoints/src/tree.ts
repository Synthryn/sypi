import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeGitSync } from "@synthryn/sypi/sdk/process";

const LIMIT_MS = 30_000;
const git = (
  workspace: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  maxBuffer = 1 << 24,
) => {
  // Snapshots hold the files' own bytes: no filter of the repository rewrites them.
  const safe = safeGitSync(workspace, args, { env: { ...process.env, ...env }, raw: true });
  return execFileSync("git", safe.args, {
    cwd: workspace,
    env: safe.env,
    timeout: LIMIT_MS,
    maxBuffer,
    stdio: ["ignore", "pipe", "ignore"],
  });
};

/** Where git writes a snapshot's objects: a private folder, with the repository's own only read. */
function store(workspace: string, objects: string): NodeJS.ProcessEnv {
  const real = git(workspace, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]);
  return {
    GIT_OBJECT_DIRECTORY: objects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: real.toString().trim(),
  };
}

/** Bytes of the files a snapshot would have to copy: the changed and untracked ones. */
function dirtyBytes(workspace: string): number {
  return git(workspace, ["ls-files", "-z", "-m", "-o", "--exclude-standard", "--", "."])
    .toString()
    .split("\0")
    .reduce(
      (sum, path) =>
        sum + ((path && statSync(join(workspace, path), { throwIfNoEntry: false })?.size) || 0),
      0,
    );
}

/**
 * The working tree under `workspace` (tracked and untracked files, ignored ones left out) as a git
 * tree id, written through a private index and object folder so the repository is never touched.
 * Undefined outside a repository, past `maxBytes` of changes, or when git fails.
 */
export function workTree(workspace: string, objects: string, maxBytes: number): string | undefined {
  const folder = mkdtempSync(join(tmpdir(), "sypi-checkpoints-"));
  try {
    if (dirtyBytes(workspace) > maxBytes) return undefined;
    mkdirSync(objects, { recursive: true, mode: 0o700 });
    const index = join(folder, "index");
    const real = git(workspace, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
      .toString()
      .trim();
    // A warm copy of the real index keeps unchanged files from being hashed again.
    if (existsSync(real)) {
      copyFileSync(real, index);
      // Git reads again only files as new as the index: a newer copy would hide a quick edit of the same size.
      const written = Math.floor(statSync(real).mtimeMs / 1000);
      utimesSync(index, written, written);
    }
    const env = { GIT_INDEX_FILE: index, ...store(workspace, objects) };
    git(workspace, ["add", "-A", "--", "."], env);
    return git(workspace, ["write-tree"], env).toString().trim();
  } catch {
    return undefined;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Paths (relative to the repository root) that differ between two trees. */
export function treeDiff(
  workspace: string,
  from: string,
  to: string,
  objects: string,
): string[] | undefined {
  try {
    const args = ["diff-tree", "-r", "--name-only", "-z", "--no-renames", "--relative", from, to];
    return git(workspace, args, store(workspace, objects))
      .toString()
      .split("\0")
      .filter((path) => path !== "");
  } catch {
    return undefined;
  }
}

/** The bytes `path` has in `tree`: null when absent there, "too-large" past `maxBytes`, undefined when git failed. */
export function treeBlob(
  workspace: string,
  tree: string,
  path: string,
  maxBytes: number,
  objects: string,
): Buffer | null | "too-large" | undefined {
  try {
    const env = store(workspace, objects);
    if (git(workspace, ["ls-tree", "-z", tree, "--", path], env).length === 0) return null;
    return git(workspace, ["cat-file", "blob", `${tree}:./${path}`], env, maxBytes + 1);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOBUFS" ? "too-large" : undefined;
  }
}
