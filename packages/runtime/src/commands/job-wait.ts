import type { Job } from "./job-types.ts";

/** Waits until one (`any`) or all of the `pending` jobs settle, the time runs out or `signal` aborts. */
export async function settleJobs(
  pending: readonly Job[],
  watchedCount: number,
  input: {
    readonly timeoutMs: number;
    readonly until: "any" | "all";
    readonly signal?: AbortSignal;
  },
): Promise<{ readonly timedOut: boolean; readonly aborted: boolean }> {
  if (pending.length === 0 || (input.until === "any" && pending.length < watchedCount))
    return { timedOut: false, aborted: false };
  const timeout = new AbortController();
  const outcome = await Promise.race([
    (input.until === "any"
      ? Promise.race(pending.map((job) => job.settled))
      : Promise.all(pending.map((job) => job.settled))
    ).then(() => "settled" as const),
    new Promise<"timeout">((accept) => {
      const timer = setTimeout(() => accept("timeout"), input.timeoutMs);
      timeout.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }),
    new Promise<"aborted">((accept) => {
      if (input.signal?.aborted) accept("aborted");
      input.signal?.addEventListener("abort", () => accept("aborted"), { once: true });
    }),
  ]).finally(() => timeout.abort());
  return { timedOut: outcome === "timeout", aborted: outcome === "aborted" };
}
