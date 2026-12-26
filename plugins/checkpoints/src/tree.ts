import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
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

/**
 * The working tree (tracked and untracked files, ignored ones left out) as a git tree id, written
 * through a private copy of the index so the repository's own staging area is never touched.
 * Undefined outside a repository or when git fails.
 */
export function workTree(workspace: string): string | undefined {
  if (!existsSync(join(workspace, ".git"))) return undefined;
  const folder = mkdtempSync(join(tmpdir(), "sypi-checkpoints-"));
  try {
    const index = join(folder, "index");
    const real = git(workspace, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
      .toString()
      .trim();
    // A warm copy of the real index keeps unchanged files from being hashed again.
    if (existsSync(real)) copyFileSync(real, index);
    const env = { GIT_INDEX_FILE: index };
    git(workspace, ["add", "-A", "--", "."], env);
    return git(workspace, ["write-tree"], env).toString().trim();
  } catch {
    return undefined;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Paths (relative to the repository root) that differ between two trees. */
export function treeDiff(workspace: string, from: string, to: string): string[] | undefined {
  try {
    return git(workspace, ["diff-tree", "-r", "--name-only", "-z", "--no-renames", from, to])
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
): Buffer | null | "too-large" | undefined {
  try {
    if (git(workspace, ["ls-tree", "-z", tree, "--", path]).length === 0) return null;
    return git(workspace, ["cat-file", "blob", `${tree}:${path}`], {}, maxBytes + 1);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOBUFS" ? "too-large" : undefined;
  }
}
