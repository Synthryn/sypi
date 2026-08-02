import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "./state-paths.ts";
import type { SubagentAgentRecord, SubagentMergeResult } from "./subagent-facade.ts";

/** Run git in `cwd`, rejecting on a non-zero exit. */
export function runSubagentGit(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function gitOutput(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** Short random suffix so isolated worktree paths never collide across sessions. */
export function subagentWorktreeToken(): string {
  return randomBytes(4).toString("hex");
}

function isNodeModulesPath(path: string): boolean {
  return path.split("/").includes("node_modules");
}

async function stripStagedNodeModules(worktree: string): Promise<void> {
  let staged: string;
  try {
    staged = await gitOutput(["diff", "--cached", "--name-only"], worktree);
  } catch {
    return;
  }
  const paths = staged
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && isNodeModulesPath(line));
  if (paths.length === 0) return;
  try {
    await runSubagentGit(["reset", "-q", "--", ...paths], worktree);
  } catch {
    // A failed cleanup leaves the original index intact for the atomic apply below.
  }
}

/** Apply an isolated child's staged patch to the repository root without a branch merge. */
export async function mergeSubagentWorktree(
  record: SubagentAgentRecord,
  repoRoot: string,
): Promise<SubagentMergeResult> {
  try {
    await runSubagentGit(["add", "-A"], record.worktree);
    await stripStagedNodeModules(record.worktree);
    const patch = await gitOutput(["diff", "--cached", "--binary"], record.worktree);
    if (patch.trim() === "") return { ok: true, noop: true };
    const patchFile = join(
      extensionStateDir("subagents"),
      `merge-${record.id}-${subagentWorktreeToken()}.patch`,
    );
    writeFileSync(patchFile, patch);
    try {
      await runSubagentGit(["apply", "--whitespace=nowarn", patchFile], repoRoot);
    } finally {
      try {
        unlinkSync(patchFile);
      } catch {
        // The temporary patch was already removed.
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "merge conflict — resolve in the worktree, or prune to discard" };
  }
}

/** Best-effort removal of one isolated worktree and stale administration entries. */
export async function pruneSubagentWorktree(
  record: SubagentAgentRecord,
  repoRoot: string,
): Promise<void> {
  try {
    await runSubagentGit(["worktree", "remove", "--force", record.worktree], repoRoot);
  } catch {
    // A busy or missing path still permits git's following prune attempt.
  }
  try {
    await runSubagentGit(["worktree", "prune"], repoRoot);
  } catch {
    // Cleanup is deliberately best-effort.
  }
}
