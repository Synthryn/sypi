import type { LifecycleEvent } from "../../../../../packages/protocol/src/event-contract.ts";
import type { Clock } from "./clock.ts";

type Ids = { clientId: string; submissionId: string; callId: string };

type JobState = {
  readonly label: string;
  readonly startedAt: number;
  readonly callId: string;
  output: string;
  status: "running" | "exited" | "cancelled";
  endedAt: number | null;
  exitCode: number | null;
};

/** A window of a job's output, as the runtime's `client.job.output` answers. */
export interface FixtureJobOutput {
  readonly offset: number;
  readonly nextOffset: number;
  readonly end: number;
  readonly text: string;
  readonly done: boolean;
}

/** A script's handle on one background job it started. */
export interface FixtureJob {
  /** The job wrote `text`. */
  write(text: string): void;
  /** The job ended with `exitCode` (a no-op once it ended or was cancelled). */
  end(exitCode: number): void;
}

/** Background jobs of a fixture run: the same `job.updated` events the runtime sends, with cancel and output reads. */
export class FixtureJobs {
  readonly #jobs = new Map<string, JobState>();
  readonly #clock: Clock;
  readonly #emit: (event: LifecycleEvent) => void;
  readonly #ids: (callId: string) => Ids;

  constructor(clock: Clock, emit: (event: LifecycleEvent) => void, ids: (callId: string) => Ids) {
    this.#clock = clock;
    this.#emit = emit;
    this.#ids = ids;
  }

  start(jobId: string, callId: string, label: string): FixtureJob {
    const job: JobState = {
      label,
      callId,
      startedAt: this.#clock.now(),
      output: "",
      status: "running",
      endedAt: null,
      exitCode: null,
    };
    this.#jobs.set(jobId, job);
    this.#publish(jobId, job);
    return {
      write: (text) => {
        if (job.status !== "running") return;
        job.output += text;
        this.#publish(jobId, job);
      },
      end: (exitCode) => {
        if (job.status !== "running") return;
        job.status = "exited";
        job.exitCode = exitCode;
        job.endedAt = this.#clock.now();
        this.#publish(jobId, job);
      },
    };
  }

  /** Stops a running job; false when it is unknown or already over. */
  cancel(jobId: string): boolean {
    const job = this.#jobs.get(jobId);
    if (job?.status !== "running") return false;
    job.status = "cancelled";
    job.endedAt = this.#clock.now();
    this.#publish(jobId, job);
    return true;
  }

  output(jobId: string, offset: number, limit: number): FixtureJobOutput | undefined {
    const job = this.#jobs.get(jobId);
    if (job === undefined) return undefined;
    const bytes = Buffer.from(job.output);
    const from = Math.min(offset, bytes.length);
    const slice = bytes.subarray(from, from + limit);
    return {
      offset: from,
      nextOffset: from + slice.length,
      end: bytes.length,
      text: slice.toString("utf8"),
      done: job.status !== "running" && from + slice.length === bytes.length,
    };
  }

  #publish(jobId: string, job: JobState): void {
    const tail = Buffer.from(job.output).subarray(-1000).toString("utf8");
    this.#emit({
      kind: "job.updated",
      ...this.#ids(job.callId),
      jobId,
      label: job.label,
      status: job.status,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      exitCode: job.exitCode,
      signal: null,
      outputBytes: Buffer.byteLength(job.output),
      tail,
    });
  }
}
