import { MAX_ACTIVITY_TEXT, type ActivityEvent } from "../../../protocol/src/event-contract.ts";
import {
  EMPTY_WINDOW,
  OutputWindow,
  decode,
  safe,
  type JobStream,
  type RedactOutput,
} from "./job-output.ts";
import { compileWatch, LineWatch } from "./job-watch.ts";
import { settleJobs } from "./job-wait.ts";
import {
  endOf,
  newJob,
  type Job,
  type JobEnd,
  type JobSnapshot,
  type JobStartInput,
  type JobWaitResult,
} from "./job-types.ts";
import { runOwnedCommand } from "./process-runner.ts";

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
  /** A stopped run stops the session's running jobs with it; off keeps them until they end or the runtime closes. */
  readonly stopWithRun: boolean;
  /** A job's ending (and the lines it was asked to watch for) is sent to the agent without a `wait`. */
  readonly autoDeliver: boolean;
  /** A foreground command still running after this long moves to the background; 0 keeps it in front. */
  readonly autoBackgroundMs: number;
  /** Matching lines one job may deliver in all. */
  readonly watchMaxLines: number;
  /** Least time between two deliveries of matching lines of one job. */
  readonly watchIntervalMs: number;
}

/** What a job tells the agent unprompted: a batch of watched lines, or its ending. */
export interface JobNotice {
  readonly sessionKey: string;
  /** The client whose work the job is. */
  readonly clientId: string;
  readonly jobId: string;
  readonly kind: "lines" | "ended";
  readonly text: string;
}

/** The pause before an ending is sent, so a `wait` that is about to report it gets there first. */
const ENDING_DELAY_MS = 50;

const DEFAULT_JOB_LIMITS: JobLimits = Object.freeze({
  maxRunning: 8,
  maxRetained: 32,
  maxOutputBytes: 1024 * 1024,
  tailBytes: 1024,
  deadlineMs: 60 * 60_000,
  emitIntervalMs: 500,
  stopWithRun: true,
  autoDeliver: true,
  autoBackgroundMs: 0,
  watchMaxLines: 20,
  watchIntervalMs: 10_000,
});

/**
 * Commands the model started in the background. A job runs under the same process runner as any
 * command (its grant and approval were settled before `start`), keeps its output in a bounded
 * window, and is owned by one session: stopping the session cancels it.
 */
export class JobManager {
  #limits: JobLimits;
  readonly #jobs = new Map<string, Job>();
  /** The session's redactor, applied to everything read from a job. */
  redact: RedactOutput | undefined;
  /**
   * Set by the service: leaves the notice for the session's agent. Returns whether it was taken (a
   * full inbox or a flood of messages refuses it).
   */
  onNotice: ((notice: JobNotice) => boolean) | undefined;
  /** Set by the service: a job started or ended, in any session. */
  onChange: (() => void) | undefined;
  /** Set by the service: the client a new job works for, when its scope does not name that itself. */
  clientOf: ((job: Pick<Job, "sessionKey" | "scope">) => string) | undefined;

  constructor(limits: Partial<JobLimits> = {}) {
    this.#limits = Object.freeze({ ...DEFAULT_JOB_LIMITS, ...limits });
  }

  get limits(): JobLimits {
    return this.#limits;
  }

  /** Takes the limits whole (what is not named is the default) for jobs started and decisions made from now on; running jobs keep the deadline they began with. */
  setLimits(limits: Partial<JobLimits>): void {
    this.#limits = Object.freeze({ ...DEFAULT_JOB_LIMITS, ...limits });
  }

  /** Starts `input.command`; undefined when the running-job cap is reached. */
  start(input: JobStartInput): JobSnapshot | undefined {
    if (this.#running().length >= this.limits.maxRunning) return undefined;
    const { job, finish } = newJob(
      this.#owned(input),
      new OutputWindow(this.limits.maxOutputBytes),
    );
    const { controller } = job;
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
          ...(input.interactive
            ? {
                onStdin: (write: (text: string) => void, end: () => void) => {
                  job.stdin = write;
                  job.endStdin = end;
                },
              }
            : {}),
        });
        job.exitCode = result.exitCode;
        job.signal = result.signal;
        job.status = endOf(result);
      } catch {
        job.status = "failed";
      }
      this.#ended(job);
      input.onEnd?.();
      finish();
    })();
    this.#emit(job);
    this.#changed();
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
    const { job } = newJob(
      this.#owned(input),
      new OutputWindow(this.limits.maxOutputBytes),
      (done) => ({
        stoppable: input.stop !== undefined,
        finish: done,
        ...(input.input ? { input: input.input } : {}),
      }),
    );
    const { controller } = job;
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
    this.#changed();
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
    this.#ended(job);
    job.external?.finish();
  }

  #ended(job: Job): void {
    job.endedAt = Date.now();
    clearTimeout(job.timer);
    job.timer = undefined;
    this.#emit(job);
    this.#evict(job.sessionKey);
    this.#announceEnd(job);
    this.#changed();
  }

  /**
   * Asks to hear of output lines that match `source` from now on, while the job runs; replaces an
   * earlier pattern. Returns the reason it was refused, or undefined when the watch is set.
   */
  watch(sessionKey: string, jobId: string, source: string): string | undefined {
    const job = this.#own(sessionKey, jobId);
    if (job?.status !== "running") return `job ${jobId} is not running`;
    if (!this.limits.autoDeliver) return "jobs.autoDeliver is off: nothing is sent to the agent";
    let pattern: RegExp;
    try {
      pattern = compileWatch(source);
    } catch (error) {
      return error instanceof Error ? error.message : "not a valid pattern";
    }
    job.watch?.end();
    job.watch = new LineWatch(
      pattern,
      this.limits.watchMaxLines,
      this.limits.watchIntervalMs,
      (lines, last) =>
        this.#tell(job, "lines", [
          `Background job ${job.jobId} (${job.label}) wrote lines matching /${source}/:`,
          ...lines,
          ...(last ? [`(${this.limits.watchMaxLines} lines sent; no more will be)`] : []),
        ]),
      this.redact,
    );
    return undefined;
  }

  list(sessionKey: string): readonly JobSnapshot[] {
    return [...this.#jobs.values()]
      .filter((job) => job.sessionKey === sessionKey)
      .map((job) => this.#snapshot(job));
  }

  /**
   * Every job the runtime keeps, in any session, with the session that owns it. `unseen`: the job
   * ended and no window had read that until now, so this reader never heard of it ending.
   * `readable` leaves out sessions the reader may not know of, whose endings stay unseen.
   */
  listAll(readable: (sessionKey: string) => boolean = () => true): readonly {
    readonly sessionKey: string;
    readonly job: JobSnapshot;
    readonly unseen: boolean;
  }[] {
    const jobs = [...this.#jobs.values()].filter((job) => readable(job.sessionKey));
    return jobs.map((job) => {
      const unseen = job.status !== "running" && !job.told;
      if (job.status !== "running") job.told = true;
      return { sessionKey: job.sessionKey, job: this.#snapshot(job), unseen };
    });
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
    const { timedOut, aborted } = await settleJobs(pending, watched.length, input);
    const jobs = watched.map((job) => this.#snapshot(job, input.tailBytes));
    for (const job of watched) job.delivered ||= job.status !== "running";
    return { jobs, timedOut, aborted };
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
    await this.#stop(this.#running().filter((job) => job.sessionKey === sessionKey));
  }

  /** What stopping a run does to its session's jobs: they stop with it unless `stopWithRun` is off. */
  async stopForRun(sessionKey: string): Promise<void> {
    if (!this.limits.stopWithRun) return;
    await this.#stop(
      this.#running().filter((job) => job.sessionKey === sessionKey && !job.detached),
    );
  }

  /** Whether a job of `clientId`'s work runs, in any session. */
  runsFor(clientId: string): boolean {
    return this.#running().some((job) => job.clientId === clientId);
  }

  /** Stops every running job of `clientId`'s work, in any session, those that outlive their run too. */
  async stopFor(clientId: string): Promise<void> {
    await this.#stop(this.#running().filter((job) => job.clientId === clientId));
  }

  /** Whether the session's job outlives its run; undefined when the job is not the session's. */
  detached(sessionKey: string, jobId: string): boolean | undefined {
    return this.#own(sessionKey, jobId)?.detached;
  }

  /** Lets a running job outlive its run (or not); false when it is not the session's running job. */
  setDetached(sessionKey: string, jobId: string, detached: boolean): boolean {
    const job = this.#own(sessionKey, jobId);
    if (job?.status !== "running") return false;
    job.detached = detached;
    return true;
  }

  /** Stops every job of every session (runtime shutdown). */
  async cancelAll(): Promise<void> {
    await this.#stop(this.#running());
  }

  async #stop(jobs: readonly Job[]): Promise<void> {
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.settled));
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
    const { from, to, bytes } = window.page(range.offset, range.limit, this.#growing(job));
    const nextOffset = to;
    return {
      offset: from,
      nextOffset,
      end: window.written,
      text: safe(decode(bytes, from === window.start, nextOffset === window.written), this.redact),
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
    return job?.status === "running" && (job.external?.input ?? job.stdin) !== undefined;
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
    const write = job.external ? job.external.input : job.stdin;
    if (write === undefined) return "no-input";
    write(text);
    return "sent";
  }

  /** Closes a running interactive job's stdin so the command sees end of input. */
  closeInput(sessionKey: string, jobId: string): "closed" | "unknown" | "ended" | "no-input" {
    const job = this.#own(sessionKey, jobId);
    if (job === undefined) return "unknown";
    if (job.status !== "running") return "ended";
    if (job.endStdin === undefined) return "no-input";
    job.endStdin();
    delete job.endStdin;
    delete job.stdin;
    return "closed";
  }

  /** Whether the session's running job still has a stdin it can close. */
  closesInput(sessionKey: string, jobId: string): boolean {
    const job = this.#own(sessionKey, jobId);
    return job?.status === "running" && job.endStdin !== undefined;
  }

  #announceEnd(job: Job): void {
    job.watch?.end();
    if (!this.limits.autoDeliver || job.status === "cancelled") return;
    const timer = setTimeout(() => {
      if (job.delivered) return; // a `wait` reported it meanwhile
      const { exitCode, status } = job;
      const tail = this.#tail(job, this.limits.tailBytes);
      const sent = this.#tell(job, "ended", [
        `Background job ${job.jobId} (${job.label}) ${status === "exited" ? "finished" : status}${exitCode === null ? "" : ` with exit code ${exitCode}`}.`,
        ...(tail === "" ? [] : ["Last output:", tail]),
      ]);
      if (sent) job.delivered = true;
    }, ENDING_DELAY_MS);
    timer.unref();
  }

  #tell(job: Job, kind: JobNotice["kind"], text: readonly string[]): boolean {
    try {
      return (
        this.onNotice?.({
          sessionKey: job.sessionKey,
          clientId: job.clientId,
          jobId: job.jobId,
          kind,
          text: text.join("\n"),
        }) === true
      );
    } catch {
      return false;
    }
  }

  #append(job: Job, chunk: Buffer, stream?: JobStream): void {
    job.watch?.feed(chunk);
    job.output.append(chunk);
    if (stream !== undefined)
      (job.streams[stream] ??= new OutputWindow(this.limits.maxOutputBytes)).append(chunk);
    this.#emitSoon(job);
  }

  /** A running job that takes no input holds its unfinished line back; a prompt must show. */
  #growing(job: Job): boolean {
    return job.status === "running" && (job.external?.input ?? job.stdin) === undefined;
  }

  /** The last `bytes` of the output, redacted with the lines around the cut in view. */
  #tail(job: Job, bytes: number): string {
    const window = job.output;
    const page = window.page(window.written - bytes, bytes, this.#growing(job));
    const atStart = page.from === window.start;
    const text = safe(decode(page.bytes, atStart, page.to === window.written), this.redact);
    return text.slice(-bytes).replace(/^[\udc00-\udfff]/u, "");
  }

  #owned<Input extends Pick<Job, "sessionKey" | "scope">>(input: Input) {
    return { ...input, clientId: this.clientOf?.(input) ?? input.scope.clientId };
  }

  #own(sessionKey: string, jobId: string): Job | undefined {
    const job = this.#jobs.get(jobId);
    return job?.sessionKey === sessionKey ? job : undefined;
  }

  #running(): Job[] {
    return [...this.#jobs.values()].filter((job) => job.status === "running");
  }

  #snapshot(job: Job, tailBytes = this.limits.tailBytes): JobSnapshot {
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
      tail: this.#tail(job, tailBytes),
    });
  }

  #changed(): void {
    try {
      this.onChange?.();
    } catch {
      // A window that cannot be told changes nothing about the job.
    }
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
