import type { ActivityEvent } from "../../../protocol/src/event-contract.ts";
import { randomUUID } from "node:crypto";
import type { OutputWindow } from "./job-output.ts";
import type { LineWatch } from "./job-watch.ts";
import type { OwnedCommandInput, OwnedCommandResult } from "./process-runner.ts";

export const JOB_STATUSES = ["running", "exited", "failed", "cancelled", "timed_out"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** What a client or the model may read about a job; output only ever leaves redacted. */
export interface JobSnapshot {
  readonly jobId: string;
  readonly callId: string;
  /** The command as the approval card shows it (redacted display form). */
  readonly label: string;
  readonly status: JobStatus;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly exitCode: number | null;
  readonly signal: string | null;
  /** Bytes the job wrote in all; the retained window may start later. */
  readonly outputBytes: number;
  readonly tail: string;
}

export type JobEnd = Exclude<JobStatus, "running">;

export interface Job {
  readonly jobId: string;
  readonly sessionKey: string;
  readonly callId: string;
  readonly label: string;
  readonly startedAt: number;
  readonly scope: { readonly clientId: string; readonly submissionId: string };
  readonly sink: ((event: ActivityEvent) => void) | undefined;
  readonly output: OutputWindow;
  /** What each stream wrote, kept apart from `output` and created on its first byte. */
  readonly streams: { stdout?: OutputWindow; stderr?: OutputWindow };
  readonly controller: AbortController;
  readonly settled: Promise<void>;
  /** Writes to the command's stdin; set once an interactive command has started. */
  stdin?: (text: string) => void;
  /** Closes that stdin. */
  endStdin?: () => void;
  /** Set for a job a package runs itself: it is told to stop and reports its own output and end. */
  readonly external?: {
    readonly stoppable: boolean;
    readonly finish: () => void;
    readonly input?: (text: string) => void;
  };
  status: JobStatus;
  /** A `wait` has handed the model this job's ending. */
  delivered: boolean;
  /** A window has read the job's ending (`listAll`); an ending nobody read is still news. */
  told: boolean;
  /** Picks output lines the model asked to hear about while the job runs. */
  watch?: LineWatch;
  /** Keeps running when its run stops (`@jobs/<id>/mode`); the session ending still stops it. */
  detached: boolean;
  endedAt: number | null;
  exitCode: number | null;
  signal: string | null;
  timer: NodeJS.Timeout | undefined;
  lastEmit: number;
}

export type JobStartInput = {
  readonly sessionKey: string;
  readonly scope: { readonly clientId: string; readonly submissionId: string };
  readonly callId: string;
  readonly label: string;
  readonly sink: ((event: ActivityEvent) => void) | undefined;
  /** Runs once the job has ended, whatever the way. */
  readonly onEnd?: () => void;
  /** Opens a stdin pipe so `@jobs/<id>/stdin` reaches the command; only for a service the call asked for. */
  readonly interactive?: boolean;
  readonly command: Pick<OwnedCommandInput, "executable" | "argv" | "cwd" | "env"> &
    Partial<Pick<OwnedCommandInput, "terminationGraceMs" | "cleanupBudgetMs">>;
};

export type JobWaitResult = {
  readonly jobs: readonly JobSnapshot[];
  readonly timedOut: boolean;
  /** The wait ended because `signal` aborted, not because a job did or time ran out. */
  readonly aborted: boolean;
};

export const endOf = (result: OwnedCommandResult): JobEnd => {
  switch (result.status) {
    case "exited":
      return "exited";
    case "cancelled":
      return "cancelled";
    case "timed_out":
      return "timed_out";
    default:
      return "failed";
  }
};

/** A running job record with its settle promise; `external` marks a job a package runs itself. */
export function newJob(
  from: Pick<Job, "sessionKey" | "callId" | "label" | "scope" | "sink">,
  output: OutputWindow,
  external?: (finish: () => void) => NonNullable<Job["external"]>,
): { readonly job: Job; readonly finish: () => void } {
  let finish!: () => void;
  const settled = new Promise<void>((accept) => {
    finish = accept;
  });
  const job: Job = {
    jobId: randomUUID(),
    sessionKey: from.sessionKey,
    callId: from.callId,
    label: from.label,
    startedAt: Date.now(),
    scope: from.scope,
    sink: from.sink,
    output,
    streams: {},
    controller: new AbortController(),
    settled,
    ...(external ? { external: external(finish) } : {}),
    status: "running",
    delivered: false,
    told: false,
    detached: false,
    endedAt: null,
    exitCode: null,
    signal: null,
    timer: undefined,
    lastEmit: 0,
  };
  return { job, finish };
}
