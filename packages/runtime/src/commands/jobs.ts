import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { MAX_ACTIVITY_TEXT, type ActivityEvent } from "../../../protocol/src/event-contract.ts";
import { redactStructured } from "../redaction/structured.ts";
import {
  runOwnedCommand,
  type OwnedCommandInput,
  type OwnedCommandResult,
} from "./process-runner.ts";

export const JOB_STATUSES = ["running", "exited", "failed", "cancelled", "timed_out"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** What a client or the model may read about a job; output only ever leaves redacted. */
interface JobSnapshot {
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

export interface JobLimits {
  /** Jobs running at once, across the runtime. */
  readonly maxRunning: number;
  /** Finished jobs kept readable per session; the oldest leave first. */
  readonly maxRetained: number;
  /** Output kept per job; the oldest bytes leave first. */
  readonly maxOutputBytes: number;
  /** Bytes of the newest output a snapshot carries. */
  readonly tailBytes: number;
  /** A job still running after this long is stopped. */
  readonly deadlineMs: number;
  /** Least time between two `job.updated` events of a running job. */
  readonly emitIntervalMs: number;
}

const DEFAULT_JOB_LIMITS: JobLimits = Object.freeze({
  maxRunning: 8,
  maxRetained: 32,
  maxOutputBytes: 1024 * 1024,
  tailBytes: 1024,
  deadlineMs: 60 * 60_000,
  emitIntervalMs: 500,
});

/** A job's output retained within a byte window; offsets count every byte ever written. */
class OutputWindow {
  readonly #limit: number;
  #chunks: Buffer[] = [];
  #held = 0;
  #written = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get written(): number {
    return this.#written;
  }

  /** Offset of the first retained byte. */
  get start(): number {
    return this.#written - this.#held;
  }

  append(chunk: Buffer): void {
    this.#written += chunk.length;
    this.#chunks.push(Buffer.from(chunk));
    this.#held += chunk.length;
    while (this.#held > this.#limit && this.#chunks.length > 0) {
      const first = this.#chunks[0] as Buffer;
      const excess = this.#held - this.#limit;
      if (first.length <= excess) {
        this.#chunks.shift();
        this.#held -= first.length;
      } else {
        this.#chunks[0] = first.subarray(excess);
        this.#held -= excess;
      }
    }
  }

  /** Up to `limit` retained bytes from `offset` (raised to the window's start). */
  read(offset: number, limit: number): { readonly from: number; readonly bytes: Buffer } {
    const from = Math.min(Math.max(offset, this.start), this.#written);
    const to = Math.min(this.#written, from + limit);
    const parts: Buffer[] = [];
    let position = this.start;
    for (const chunk of this.#chunks) {
      const end = position + chunk.length;
      if (end > from && position < to)
        parts.push(
          chunk.subarray(Math.max(from, position) - position, Math.min(to, end) - position),
        );
      position = end;
    }
    return { from, bytes: Buffer.concat(parts) };
  }

  tail(limit: number): Buffer {
    return this.read(Math.max(0, this.#written - limit), limit).bytes;
  }
}

export type JobStream = "stdout" | "stderr";
const EMPTY_WINDOW = new OutputWindow(0);

/** Decodes a slice cut at arbitrary offsets: characters split by a cut edge are dropped. */
function decode(bytes: Buffer, atStart: boolean, atEnd: boolean): string {
  let text = bytes.toString("utf8");
  if (!atStart) text = text.replace(/^\uFFFD+/u, "");
  if (!atEnd) text = text.replace(/\uFFFD+$/u, "");
  return text;
}

/** Output fit to show: secrets masked, terminal escape sequences dropped, other control characters written out. */
function safe(text: string): string {
  const plain = redactStructured(stripVTControlCharacters(text).replace(/\r\n?/gu, "\n")).value;
  let shown = "";
  for (const character of plain) {
    const code = character.codePointAt(0) ?? 0;
    shown +=
      (code < 0x20 && code !== 0x0a && code !== 0x09) || code === 0x7f
        ? `\\u${code.toString(16).padStart(4, "0")}`
        : character;
  }
  return shown;
}

type JobEnd = Exclude<JobStatus, "running">;

interface Job {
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
  /** Set for a job a package runs itself: it is told to stop and reports its own output and end. */
  readonly external?: {
    readonly stoppable: boolean;
    readonly finish: () => void;
    readonly input?: (text: string) => void;
  };
  status: JobStatus;
  /** A `wait` has handed the model this job's ending. */
  delivered: boolean;
  endedAt: number | null;
  exitCode: number | null;
  signal: string | null;
  timer: NodeJS.Timeout | undefined;
  lastEmit: number;
}

type JobStartInput = {
  readonly sessionKey: string;
  readonly scope: { readonly clientId: string; readonly submissionId: string };
  readonly callId: string;
  readonly label: string;
  readonly sink: ((event: ActivityEvent) => void) | undefined;
  /** Runs once the job has ended, whatever the way. */
  readonly onEnd?: () => void;
  readonly command: Pick<OwnedCommandInput, "executable" | "argv" | "cwd" | "env"> &
    Partial<Pick<OwnedCommandInput, "terminationGraceMs" | "cleanupBudgetMs">>;
};

type JobWaitResult = {
  readonly jobs: readonly JobSnapshot[];
  readonly timedOut: boolean;
  /** The wait ended because `signal` aborted, not because a job did or time ran out. */
  readonly aborted: boolean;
};

const endOf = (result: OwnedCommandResult): JobEnd => {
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

/**
 * Commands the model started in the background. A job runs under the same process runner as any
 * command (its grant and approval were settled before `start`), keeps its output in a bounded
 * window, and is owned by one session: stopping the session cancels it.
 */
export class JobManager {
  readonly limits: JobLimits;
  readonly #jobs = new Map<string, Job>();

  constructor(limits: Partial<JobLimits> = {}) {
    this.limits = Object.freeze({ ...DEFAULT_JOB_LIMITS, ...limits });
  }

  /** Starts `input.command`; undefined when the running-job cap is reached. */
  start(input: JobStartInput): JobSnapshot | undefined {
    if (this.#running().length >= this.limits.maxRunning) return undefined;
    const controller = new AbortController();
    const output = new OutputWindow(this.limits.maxOutputBytes);
    let finish!: () => void;
    const settled = new Promise<void>((accept) => {
      finish = accept;
    });
    const job: Job = {
      jobId: randomUUID(),
      sessionKey: input.sessionKey,
      callId: input.callId,
      label: input.label,
      startedAt: Date.now(),
      scope: input.scope,
      sink: input.sink,
      output,
      streams: {},
      controller,
      settled,
      status: "running",
      delivered: false,
      endedAt: null,
      exitCode: null,
      signal: null,
      timer: undefined,
      lastEmit: 0,
    };
    this.#jobs.set(job.jobId, job);
    const observe = (stream: JobStream) => (chunk: Buffer) => this.#append(job, chunk, stream);
    void (async () => {
      try {
        const result = await runOwnedCommand({
          ...input.command,
          signal: controller.signal,
          deadlineMs: this.limits.deadlineMs,
          // Observers see every byte; the windows are the only retention.
          maxStdoutBytes: 0,
          maxStderrBytes: 0,
          onStdout: observe("stdout"),
          onStderr: observe("stderr"),
        });
        job.exitCode = result.exitCode;
        job.signal = result.signal;
        job.status = endOf(result);
      } catch {
        job.status = "failed";
      }
      job.endedAt = Date.now();
      clearTimeout(job.timer);
      job.timer = undefined;
      this.#emit(job);
      this.#evict(job.sessionKey);
      input.onEnd?.();
      finish();
    })();
    this.#emit(job);
    return this.#snapshot(job);
  }

  /**
   * Adds a job a package runs itself: no process is started here. The package reports output and its
   * end through `report`; a stop (the person's, or the session's ending) calls `input.stop` and ends
   * the job as cancelled at once. Undefined when the running-job cap is reached.
   */
  startExternal(input: {
    readonly sessionKey: string;
    readonly scope: { readonly clientId: string; readonly submissionId: string };
    readonly callId: string;
    readonly label: string;
    readonly sink: ((event: ActivityEvent) => void) | undefined;
    readonly stop: (() => void) | undefined;
    /** Sends text to the package's job; absent when the job takes no input. */
    readonly input?: ((text: string) => void) | undefined;
  }): JobSnapshot | undefined {
    if (this.#running().length >= this.limits.maxRunning) return undefined;
    const controller = new AbortController();
    let finish!: () => void;
    const settled = new Promise<void>((accept) => {
      finish = accept;
    });
    const job: Job = {
      jobId: randomUUID(),
      sessionKey: input.sessionKey,
      callId: input.callId,
      label: input.label,
      startedAt: Date.now(),
      scope: input.scope,
      sink: input.sink,
      output: new OutputWindow(this.limits.maxOutputBytes),
      streams: {},
      controller,
      settled,
      external: {
        stoppable: input.stop !== undefined,
        finish,
        ...(input.input ? { input: input.input } : {}),
      },
      status: "running",
      delivered: false,
      endedAt: null,
      exitCode: null,
      signal: null,
      timer: undefined,
      lastEmit: 0,
    };
    this.#jobs.set(job.jobId, job);
    controller.signal.addEventListener(
      "abort",
      () => {
        try {
          input.stop?.();
        } finally {
          this.#endExternal(job, "cancelled", null);
        }
      },
      { once: true },
    );
    this.#emit(job);
    return this.#snapshot(job);
  }

  /** A package's report on its job: output it wrote and, once, how it ended. False when the job is not a running package job. */
  report(
    jobId: string,
    update: {
      readonly append?: string;
      /** Which stream `append` belongs to; absent means the job does not tell them apart. */
      readonly stream?: JobStream;
      readonly status?: JobEnd | "running";
      readonly exitCode?: number | null;
    },
  ): boolean {
    const job = this.#jobs.get(jobId);
    if (job?.external === undefined || job.status !== "running") return false;
    if (update.append) this.#append(job, Buffer.from(update.append), update.stream);
    if (update.status !== undefined && update.status !== "running")
      this.#endExternal(job, update.status, update.exitCode ?? null);
    return true;
  }

  #endExternal(job: Job, status: JobEnd, exitCode: number | null): void {
    if (job.status !== "running") return;
    job.status = status;
    job.exitCode = exitCode;
    job.endedAt = Date.now();
    clearTimeout(job.timer);
    job.timer = undefined;
    this.#emit(job);
    this.#evict(job.sessionKey);
    job.external?.finish();
  }

  list(sessionKey: string): readonly JobSnapshot[] {
    return [...this.#jobs.values()]
      .filter((job) => job.sessionKey === sessionKey)
      .map((job) => this.#snapshot(job));
  }

  get(sessionKey: string, jobId: string): JobSnapshot | undefined {
    const job = this.#own(sessionKey, jobId);
    return job && this.#snapshot(job);
  }

  /**
   * The named jobs, or by default every one still running plus those that ended since a wait last
   * reported them, once one (`any`) or all of them have ended.
   */
  async wait(input: {
    readonly sessionKey: string;
    readonly jobIds?: readonly string[];
    readonly timeoutMs: number;
    readonly until: "any" | "all";
    readonly tailBytes?: number;
    readonly signal?: AbortSignal;
  }): Promise<JobWaitResult> {
    const watched = (
      input.jobIds === undefined
        ? [...this.#jobs.values()].filter(
            (job) =>
              job.sessionKey === input.sessionKey && (job.status === "running" || !job.delivered),
          )
        : input.jobIds.flatMap((id) => this.#own(input.sessionKey, id) ?? [])
    ).filter((job, index, all) => all.indexOf(job) === index);
    const pending = watched.filter((job) => job.status === "running");
    let timedOut = false;
    let aborted = false;
    if (pending.length > 0 && !(input.until === "any" && pending.length < watched.length)) {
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
      timedOut = outcome === "timeout";
      aborted = outcome === "aborted";
    }
    const jobs = watched.map((job) => this.#snapshot(job, input.tailBytes));
    for (const job of watched) job.delivered ||= job.status !== "running";
    return {
      jobs,
      timedOut,
      aborted,
    };
  }

  /** The session that owns `jobId`, for callers that only hold the id. */
  owner(jobId: string): string | undefined {
    return this.#jobs.get(jobId)?.sessionKey;
  }

  /** Asks a running job to stop; false when it is unknown to the session or already over. */
  cancel(sessionKey: string, jobId: string): boolean {
    const job = this.#own(sessionKey, jobId);
    if (job?.status !== "running" || job.external?.stoppable === false) return false;
    job.controller.abort();
    return true;
  }

  /** Stops every running job of the session and resolves once they are all over. */
  async cancelSession(sessionKey: string): Promise<void> {
    const running = [...this.#jobs.values()].filter(
      (job) => job.sessionKey === sessionKey && job.status === "running",
    );
    for (const job of running) job.controller.abort();
    await Promise.all(running.map((job) => job.settled));
  }

  /** Stops every job of every session (runtime shutdown). */
  async cancelAll(): Promise<void> {
    const running = [...this.#jobs.values()].filter((job) => job.status === "running");
    for (const job of running) job.controller.abort();
    await Promise.all(running.map((job) => job.settled));
  }

  /**
   * A range of a job's redacted output (`stream`: only what it wrote to stdout or stderr);
   * undefined when the job is not the session's.
   */
  output(
    sessionKey: string,
    jobId: string,
    range: { readonly offset: number; readonly limit: number },
    stream?: JobStream,
  ):
    | {
        readonly offset: number;
        readonly nextOffset: number;
        readonly end: number;
        readonly text: string;
        readonly done: boolean;
      }
    | undefined {
    const job = this.#own(sessionKey, jobId);
    if (!job) return undefined;
    const window = stream === undefined ? job.output : (job.streams[stream] ?? EMPTY_WINDOW);
    const { from, bytes } = window.read(range.offset, range.limit);
    const nextOffset = from + bytes.length;
    return {
      offset: from,
      nextOffset,
      end: window.written,
      text: safe(decode(bytes, from === window.start, nextOffset === window.written)),
      done: job.status !== "running" && nextOffset === window.written,
    };
  }

  /** Bytes each stream wrote in all; undefined when the job is not the session's. */
  streamBytes(sessionKey: string, jobId: string): Record<JobStream, number> | undefined {
    const job = this.#own(sessionKey, jobId);
    return (
      job && { stdout: job.streams.stdout?.written ?? 0, stderr: job.streams.stderr?.written ?? 0 }
    );
  }

  /** Whether the session's running job takes input (only jobs a package runs can). */
  acceptsInput(sessionKey: string, jobId: string): boolean {
    const job = this.#own(sessionKey, jobId);
    return job?.status === "running" && job.external?.input !== undefined;
  }

  /** Hands `text` to a running job that takes input; otherwise says why not. */
  sendInput(
    sessionKey: string,
    jobId: string,
    text: string,
  ): "sent" | "unknown" | "ended" | "no-input" {
    const job = this.#own(sessionKey, jobId);
    if (job === undefined) return "unknown";
    if (job.status !== "running") return "ended";
    if (job.external?.input === undefined) return "no-input";
    job.external.input(text);
    return "sent";
  }

  #append(job: Job, chunk: Buffer, stream?: JobStream): void {
    job.output.append(chunk);
    if (stream !== undefined)
      (job.streams[stream] ??= new OutputWindow(this.limits.maxOutputBytes)).append(chunk);
    this.#emitSoon(job);
  }

  #own(sessionKey: string, jobId: string): Job | undefined {
    const job = this.#jobs.get(jobId);
    return job?.sessionKey === sessionKey ? job : undefined;
  }

  #running(): Job[] {
    return [...this.#jobs.values()].filter((job) => job.status === "running");
  }

  #snapshot(job: Job, tailBytes = this.limits.tailBytes): JobSnapshot {
    const tail = job.output.tail(tailBytes);
    return Object.freeze({
      jobId: job.jobId,
      callId: job.callId,
      label: job.label,
      status: job.status,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      exitCode: job.exitCode,
      signal: job.signal,
      outputBytes: job.output.written,
      tail: safe(decode(tail, tail.length === job.output.written, true)),
    });
  }

  #emit(job: Job): void {
    job.lastEmit = Date.now();
    try {
      const snapshot = this.#snapshot(job);
      job.sink?.({
        kind: "job.updated",
        clientId: job.scope.clientId,
        submissionId: job.scope.submissionId,
        ...snapshot,
        tail: snapshot.tail.slice(-MAX_ACTIVITY_TEXT),
      });
    } catch {
      // A presentation failure cannot change the job.
    }
  }

  #emitSoon(job: Job): void {
    if (job.timer !== undefined) return;
    const wait = Math.max(0, job.lastEmit + this.limits.emitIntervalMs - Date.now());
    job.timer = setTimeout(() => {
      job.timer = undefined;
      if (job.status === "running") this.#emit(job);
    }, wait);
  }

  #evict(sessionKey: string): void {
    const finished = [...this.#jobs.values()].filter(
      (job) => job.sessionKey === sessionKey && job.status !== "running",
    );
    for (const job of finished
      .toSorted((left, right) => (left.endedAt ?? 0) - (right.endedAt ?? 0))
      .slice(0, Math.max(0, finished.length - this.limits.maxRetained)))
      this.#jobs.delete(job.jobId);
  }
}
