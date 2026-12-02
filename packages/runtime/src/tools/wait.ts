import type { JobManager } from "../commands/jobs.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { OriginalStore } from "../artifacts/originals.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";

const MAX_JOBS = 16;
const WAIT_SECONDS = { default: 60, max: 600 };

/** The wait the model gets when it names none, and the longest it may ask for; set once at start. */
export function setWaitSeconds(defaultSeconds: number, maxSeconds: number): void {
  if (
    !Number.isSafeInteger(defaultSeconds) ||
    !Number.isSafeInteger(maxSeconds) ||
    defaultSeconds < 1 ||
    maxSeconds < 10 ||
    maxSeconds > 3600
  ) {
    throw new RangeError(
      "wait seconds must be a default of at least 1 and a maximum of 10 to 3600",
    );
  }
  WAIT_SECONDS.max = maxSeconds;
  WAIT_SECONDS.default = Math.min(defaultSeconds, maxSeconds);
}

export const waitSeconds = (): Readonly<typeof WAIT_SECONDS> => WAIT_SECONDS;
const WAIT_TAIL_BYTES = 4096;

export const WAIT_UNTIL = ["any", "all"] as const;

/** Model-facing arguments of the `wait` tool, normalised: strict schemas send every key, unused ones null. */
export interface WaitArguments {
  /** Job ids to watch; empty means every job of the session still running. */
  readonly jobs: readonly string[];
  readonly timeoutSeconds: number;
  readonly until: (typeof WAIT_UNTIL)[number];
}

/** Checks untrusted model arguments; undefined when they cannot be waited on. */
export function parseWaitArguments(
  value: Readonly<Record<string, unknown>>,
): WaitArguments | undefined {
  const jobs = value["jobs"] ?? [];
  if (
    !Array.isArray(jobs) ||
    jobs.length > MAX_JOBS ||
    !jobs.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256)
  )
    return undefined;
  const timeout = value["timeoutSeconds"] ?? WAIT_SECONDS.default;
  if (
    typeof timeout !== "number" ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > WAIT_SECONDS.max
  )
    return undefined;
  const until = value["until"] ?? "any";
  if (until !== "any" && until !== "all") return undefined;
  return { jobs: [...new Set(jobs as string[])], timeoutSeconds: timeout, until };
}

export type WaitToolResult =
  | { readonly status: "completed"; readonly operation: "wait"; readonly value: ControlObject }
  | { readonly status: "denied"; readonly reason: "policy" | "stopped" }
  | { readonly status: "reconcile"; readonly reason: "prior-effect" };

/** Runs one `wait` call as a journaled effect: it only observes jobs and spends time. */
export async function executeWait(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly sessionKey: string;
  readonly callId: string;
  readonly args: WaitArguments;
  readonly jobs: JobManager;
  /** Keeps what the wait reported as the call's original, so the saved transcript can show it again. */
  readonly originals?: OriginalStore | undefined;
  /** Masks the jobs' output tails before they are kept. */
  readonly redact?: ((text: string) => string) | undefined;
  readonly signal: AbortSignal | undefined;
}): Promise<WaitToolResult> {
  const { journal, scope, callId, args, jobs, signal } = input;
  const operation = {
    kind: "wait",
    jobs: [...args.jobs],
    timeoutSeconds: args.timeoutSeconds,
    until: args.until,
  };
  const intent = await journal.recordIntent(scope, callId, operation);
  if (!intent.created) return { status: "reconcile", reason: "prior-effect" };
  const waited = await jobs.wait({
    sessionKey: input.sessionKey,
    ...(args.jobs.length === 0 ? {} : { jobIds: args.jobs }),
    timeoutMs: args.timeoutSeconds * 1000,
    until: args.until,
    tailBytes: WAIT_TAIL_BYTES,
    ...(signal ? { signal } : {}),
  });
  const now = Date.now();
  const rows = waited.jobs.map((job) => ({
    jobId: job.jobId,
    command: job.label,
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    elapsedMs: (job.endedAt ?? now) - job.startedAt,
    outputBytes: job.outputBytes,
    tail: job.tail,
  }));
  const report = (listed: typeof rows): ControlObject => ({
    timedOut: waited.timedOut,
    // An id the session never started (or that was evicted) is reported, never silently dropped.
    unknown: args.jobs.filter((id) => !waited.jobs.some((job) => job.jobId === id)),
    jobs: listed,
  });
  const value = report(rows);
  if (!waited.aborted && input.originals && intent.effect) {
    try {
      // What is kept for the card is masked; the model gets the real tails.
      const kept = report(
        rows.map((row) => ({ ...row, tail: input.redact?.(row.tail) ?? row.tail })),
      );
      await input.originals.capture(intent.effect, {
        operation,
        result: { status: "completed", operation: "wait", value: kept },
      });
    } catch {
      // The card is a convenience; the result still reaches the model.
    }
  }
  const settled = await journal.recordResult(
    scope,
    callId,
    waited.aborted ? "cancelled" : "completed",
  );
  if (!settled.created) return { status: "reconcile", reason: "prior-effect" };
  if (waited.aborted) return { status: "denied", reason: "stopped" };
  return { status: "completed", operation: "wait", value };
}
