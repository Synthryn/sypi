import { describe, expect, it } from "vitest";
import {
  clearDiffCache,
  clearGitStatusCache,
  gitDiffStat,
  gitStatus,
  type StatuslineCommandRunner,
} from "../src/core/tui/statusline/statusline-state.ts";
import type { ExecResult } from "../src/core/exec.ts";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Drains the microtask queue until `predicate` holds, instead of a sleep —
 *  deterministic since it only waits on work already queued by settled
 *  deferreds, capped so a wrong assertion fails fast rather than hanging. */
async function flushUntil(predicate: () => boolean, maxTicks = 50): Promise<void> {
  for (let i = 0; i < maxTicks && !predicate(); i += 1) await Promise.resolve();
}

function at<T>(list: readonly T[], index: number): T {
  const value = list[index];
  if (value === undefined) throw new Error(`expected an element at index ${index}`);
  return value;
}

describe("statusline git probes: in-flight coalescing", () => {
  it("gitStatus coalesces overlapping callers onto one child process", async () => {
    clearGitStatusCache();
    const calls: Deferred<ExecResult>[] = [];
    const pi: StatuslineCommandRunner = {
      exec: async () => {
        const deferred = createDeferred<ExecResult>();
        calls.push(deferred);
        return deferred.promise;
      },
    };

    // Two callers race in before either git child has resolved.
    const first = gitStatus(pi, "/repo", 1000);
    const second = gitStatus(pi, "/repo", 1000);
    expect(calls).toHaveLength(1);

    at(calls, 0).resolve({ stdout: "main\n", stderr: "", code: 0, killed: false });
    await flushUntil(() => calls.length >= 2);
    at(calls, 1).resolve({ stdout: "3\n", stderr: "", code: 0, killed: false });

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual({ branch: "main", unpushed: 3 });
    // Both callers got the one coalesced fetch, not two independent ones.
    expect(secondResult).toBe(firstResult);
    expect(calls).toHaveLength(2);

    // A third call, still within the TTL, hits the cache — no further exec calls.
    expect(await gitStatus(pi, "/repo", 1000)).toEqual({ branch: "main", unpushed: 3 });
    expect(calls).toHaveLength(2);
  });

  it("gitDiffStat coalesces overlapping callers onto one child process", async () => {
    clearDiffCache();
    const calls: Deferred<ExecResult>[] = [];
    const pi: StatuslineCommandRunner = {
      exec: async () => {
        const deferred = createDeferred<ExecResult>();
        calls.push(deferred);
        return deferred.promise;
      },
    };

    const first = gitDiffStat(pi, "/repo", 2000);
    const second = gitDiffStat(pi, "/repo", 2000);
    expect(calls).toHaveLength(1);

    at(calls, 0).resolve({
      stdout: "2 files changed, 4 insertions(+), 1 deletion(-)\n",
      stderr: "",
      code: 0,
      killed: false,
    });

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult).toEqual({ files: 2, insertions: 4, deletions: 1 });
    expect(secondResult).toBe(firstResult);
    expect(calls).toHaveLength(1);
  });
});
