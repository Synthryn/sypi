/**
 * sypi-core/subagents/worktree — landing an isolated agent's edits.
 *
 * An isolated agent works in its own git worktree so parallel edits never
 * collide. Merging is deliberately a patch apply rather than a git merge: the
 * whole staged diff is captured against the worktree's base and applied onto
 * the repo root, so a conflict changes nothing and the worktree survives for
 * the human to resolve. Nothing here touches the project's branches or index.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "../paths.ts";
import type { AgentRecord, MergeResult } from "@synthryn/sypi-coding-agent";

/** Run git in `cwd`, rejecting on a non-zero exit. */
export function gitRunner(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/** `gitRunner` that captures stdout — used for the merge diff. */
function gitOut(args: readonly string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", [...args], { cwd, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** Short random suffix so an isolated worktree dir never collides with the
 *  `agent-N` from another session. */
export function worktreeToken(): string {
  return randomBytes(4).toString("hex");
}

/** True when a git path has a `node_modules` path segment, segment-exact so
 *  `about-node_modules/` never false-matches. */
function isNodeModulesPath(path: string): boolean {
  return path.split("/").includes("node_modules");
}

/** Unstage any `node_modules` entry before the merge patch is captured: a
 *  worktree child symlinks node_modules to reuse the main tree's deps, and
 *  `git add -A` stages that symlink — applying the patch would clobber it. */
async function stripStagedNodeModules(worktree: string): Promise<void> {
  let staged: string;
  try {
    staged = await gitOut(["diff", "--cached", "--name-only"], worktree);
  } catch {
    return;
  }
  const paths = staged
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && isNodeModulesPath(line));
  if (paths.length === 0) return;
  try {
    await gitRunner(["reset", "-q", "--", ...paths], worktree);
  } catch {
    // Couldn't unstage — the merge proceeds with the original index.
  }
}

/**
 * Merge an isolated agent's worktree edits into the working tree: stage
 * everything, capture the full patch vs its base commit, and `git apply` it
 * onto `repoRoot`. Atomic — any conflict changes nothing and the worktree is kept.
 */
export async function mergeWorktreeReal(
  record: AgentRecord,
  repoRoot: string,
): Promise<MergeResult> {
  try {
    await gitRunner(["add", "-A"], record.worktree);
    await stripStagedNodeModules(record.worktree);
    const patch = await gitOut(["diff", "--cached", "--binary"], record.worktree);
    // Empty patch = the agent changed nothing.
    if (patch.trim() === "") return { ok: true, noop: true };
    const patchFile = join(stateDir("subagents"), `merge-${record.id}-${worktreeToken()}.patch`);
    writeFileSync(patchFile, patch);
    try {
      await gitRunner(["apply", "--whitespace=nowarn", patchFile], repoRoot);
    } finally {
      try {
        unlinkSync(patchFile);
      } catch {
        // The temp patch is already gone — nothing to clean.
      }
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: "merge conflict — resolve in the worktree, or prune to discard" };
  }
}

/** Remove an isolated agent's worktree, then prune stale refs (best-effort). */
export async function pruneWorktreeReal(record: AgentRecord, repoRoot: string): Promise<void> {
  try {
    await gitRunner(["worktree", "remove", "--force", record.worktree], repoRoot);
  } catch {
    // Dir busy/gone — fall through to `prune`, which reclaims the admin entry.
  }
  try {
    await gitRunner(["worktree", "prune"], repoRoot);
  } catch {
    // Best-effort.
  }
}
