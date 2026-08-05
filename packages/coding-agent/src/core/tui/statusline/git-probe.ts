/**
 * sypi-statusline/git-probe — the two git children the HUD spawns (branch +
 * unpushed count, and the working-tree shortstat). Both sit behind a 5s TTL
 * cache and in-flight coalescing, because the footer rebuilds far faster than a
 * git process starts; a failed or non-repo probe degrades to "no git" rather
 * than surfacing an error on a line the user cannot dismiss.
 */
import type { ExtensionAPI } from "../../../extension-api.ts";
import type { DiffStat } from "./hud-types.ts";

/** Minimal command execution surface used by the package-owned HUD probes. */
export type StatuslineCommandRunner = Pick<ExtensionAPI, "exec">;

export interface GitStatus {
  branch?: string;
  unpushed?: number;
}

const GIT_STATUS_TTL_MS = 5_000;
let statusCache: { fetchedAt: number; cwd: string; status: GitStatus } | undefined;
// Coalesces overlapping callers onto the one fetch in flight for `cwd`, so a
// second probe that lands while the first hasn't resolved yet awaits the same
// result instead of spawning a duplicate git child; whichever were-two writes
// becomes one, so there's no last-completer-wins race on statusCache either.
let statusInFlight: { cwd: string; promise: Promise<GitStatus> } | undefined;

/** Drop the cached git status (tests). */
export function clearGitStatusCache(): void {
  statusCache = undefined;
  statusInFlight = undefined;
}

/** Branch + unpushed count, cached with the same 5s TTL as {@link gitDiffStat}. */
export async function gitStatus(
  pi: StatuslineCommandRunner,
  cwd: string,
  now: number,
): Promise<GitStatus> {
  const cached = statusCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < GIT_STATUS_TTL_MS) {
    return cached.status;
  }
  const pending = statusInFlight;
  if (pending !== undefined && pending.cwd === cwd) return pending.promise;
  const promise = (async (): Promise<GitStatus> => {
    let status: GitStatus;
    try {
      const branchResult = await pi.exec("git", ["-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"], {
        timeout: 2000,
      });
      if (branchResult.code !== 0) {
        status = {};
      } else {
        const branch = branchResult.stdout.trim();
        const countResult = await pi.exec("git", ["-C", cwd, "rev-list", "--count", "@{u}..HEAD"], {
          timeout: 2000,
        });
        const unpushed =
          countResult.code === 0 ? Number.parseInt(countResult.stdout.trim(), 10) : Number.NaN;
        status = Number.isNaN(unpushed) ? { branch } : { branch, unpushed };
      }
    } catch {
      status = {};
    }
    statusCache = { fetchedAt: now, cwd, status };
    return status;
  })();
  statusInFlight = { cwd, promise };
  try {
    return await promise;
  } finally {
    if (statusInFlight?.promise === promise) statusInFlight = undefined;
  }
}

/** Parse `git diff --shortstat` output. Undefined when there are no changes. */
export function parseShortstat(out: string): DiffStat | undefined {
  const files = /(\d+) files? changed/.exec(out);
  if (files === null) return undefined;
  const insertions = /(\d+) insertions?\(\+\)/.exec(out);
  const deletions = /(\d+) deletions?\(-\)/.exec(out);
  return {
    files: Number.parseInt(files[1] ?? "0", 10),
    insertions: insertions !== null ? Number.parseInt(insertions[1] ?? "0", 10) : 0,
    deletions: deletions !== null ? Number.parseInt(deletions[1] ?? "0", 10) : 0,
  };
}

const DIFF_TTL_MS = 5_000;
let diffCache: { fetchedAt: number; cwd: string; diff: DiffStat | undefined } | undefined;
// Same in-flight coalescing as statusInFlight above, for the diff probe's git child.
let diffInFlight: { cwd: string; promise: Promise<DiffStat | undefined> } | undefined;

/** Drop the cached diff (tests). */
export function clearDiffCache(): void {
  diffCache = undefined;
  diffInFlight = undefined;
}

export async function gitDiffStat(
  pi: StatuslineCommandRunner,
  cwd: string,
  now: number,
): Promise<DiffStat | undefined> {
  const cached = diffCache;
  if (cached !== undefined && cached.cwd === cwd && now - cached.fetchedAt < DIFF_TTL_MS) {
    return cached.diff;
  }
  const pending = diffInFlight;
  if (pending !== undefined && pending.cwd === cwd) return pending.promise;
  const promise = (async (): Promise<DiffStat | undefined> => {
    let diff: DiffStat | undefined;
    try {
      const result = await pi.exec("git", ["-C", cwd, "diff", "--shortstat", "HEAD"], {
        timeout: 2000,
      });
      diff = result.code === 0 ? parseShortstat(result.stdout) : undefined;
    } catch {
      diff = undefined;
    }
    diffCache = { fetchedAt: now, cwd, diff };
    return diff;
  })();
  diffInFlight = { cwd, promise };
  try {
    return await promise;
  } finally {
    if (diffInFlight?.promise === promise) diffInFlight = undefined;
  }
}
