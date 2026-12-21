import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { commandEnv, launch, type Launched } from "./exec.ts";

/** A refusal before anything started. */
export class Refusal extends Error {}

export type Status = "running" | "exited" | "stopped" | "timed_out" | "failed";

export interface Job {
  readonly id: string;
  /** The package as `ecosystem:name`. */
  readonly target: string;
  /** The command line, as the person would type it. */
  readonly command: string;
  readonly session: string;
  readonly startedAt: number;
  endedAt: number | null;
  status: Status;
  exitCode: number | null;
  signal: string | null;
  truncated: boolean;
  /** stdout and stderr as they arrived; the end is kept. */
  output: string;
}

const KEEP_FINISHED = 20;

/** The command line as a person would type it: parts with anything unusual are quoted. */
export const displayOf = (argv: readonly string[]): string =>
  argv.map((part) => (/^[\w@%+=:,./~^-]+$/u.test(part) ? part : JSON.stringify(part))).join(" ");

/** Upgrades started here: they outlive the call that started them and are stopped with the plugin. */
export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private readonly running = new Map<string, Launched>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private serial = 0;
  /** Told of output as it arrives and of each job's end; the plugin shows them in the host's Jobs tray. */
  onOutput: ((job: Job, text: string) => void) | undefined;
  onEnd: ((job: Job) => void) | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  list(): Job[] {
    return [...this.jobs.values()];
  }

  /** The package's job that is running now, if any. */
  active(target: string): Job | undefined {
    return [...this.jobs.values()].find((job) => job.target === target && job.status === "running");
  }

  start(target: string, argv: readonly string[], config: Configuration, session: string): Job {
    if (this.running.size >= config.maxRunning)
      throw new Refusal(
        `${config.maxRunning} upgrades are already running. Wait for one to finish.`,
      );
    const job: Job = {
      id: `up${++this.serial}`,
      target,
      command: displayOf(argv),
      session,
      startedAt: this.clock(),
      endedAt: null,
      status: "running",
      exitCode: null,
      signal: null,
      truncated: false,
      output: "",
    };
    this.jobs.set(job.id, job);
    this.prune();
    const launched = launch(argv, {
      cwd: this.workspace,
      env: commandEnv(config),
      timeoutMs: config.upgradeTimeoutSeconds * 1000,
      cap: config.outputBytes,
      onData: (text) => {
        const joined = job.output + text;
        if (joined.length > config.outputBytes) job.truncated = true;
        job.output = joined.slice(-config.outputBytes);
        this.onOutput?.(job, text);
      },
    });
    this.running.set(job.id, launched);
    void (async () => {
      const result = await launched.done;
      Object.assign(job, {
        status:
          result.missing || result.error !== ""
            ? "failed"
            : result.timedOut
              ? "timed_out"
              : result.stopped
                ? "stopped"
                : "exited",
        exitCode: result.code,
        signal: result.signal,
        endedAt: this.clock(),
      });
      if (result.missing) job.output = `${argv[0]}: command not found`;
      else if (result.error !== "") job.output = result.error;
      this.running.delete(job.id);
      this.onEnd?.(job);
      for (const wake of this.waiters.get(job.id) ?? []) wake();
      this.waiters.delete(job.id);
    })();
    return job;
  }

  /** Asks a running job to stop. Returns false when it was not running. */
  stop(id: string): boolean {
    const launched = this.running.get(id);
    launched?.stop();
    return launched !== undefined;
  }

  /** Resolves when the job has ended, the time is up or the signal fires. */
  wait(id: string, ms: number, signal?: AbortSignal): Promise<void> {
    if (this.jobs.get(id)?.status !== "running" || signal?.aborted) return Promise.resolve();
    const { promise, resolve } = Promise.withResolvers<void>();
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      this.waiters.get(id)?.delete(finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
    const set = this.waiters.get(id) ?? new Set();
    set.add(finish);
    this.waiters.set(id, set);
    return promise;
  }

  /** Stops everything still running; the plugin is going away. */
  shutdown() {
    for (const launched of this.running.values()) launched.stop();
  }

  private prune() {
    const finished = [...this.jobs.values()].filter((job) => job.status !== "running");
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)))
      this.jobs.delete(job.id);
  }
}

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

const STATUS: Readonly<Record<Status, NonNullable<JobReport["status"]>>> = {
  running: "running",
  exited: "exited",
  stopped: "cancelled",
  timed_out: "timed_out",
  failed: "failed",
};
/** The host takes 8 KiB of output a report. */
const PIECE = 4000;
const FLUSH_MS = 250;

/**
 * The upgrades shown in the host's Jobs tray: each is registered with one effect while a call is
 * running, and what comes after (output, the end) is reported between calls. Reports made before the
 * host confirmed the registration wait, and are dropped if the host refuses it.
 */
export class HostJobs {
  private readonly waiting = new Map<string, JobReport[] | "confirmed">();
  private readonly buffered = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly notify: Notify) {}

  /** The effect that puts a job in the tray. */
  effect(job: Job): PluginHostEffectSpec {
    this.waiting.set(job.id, []);
    return {
      kind: "job.register",
      jobId: job.id,
      title: `Upgrade ${job.target} (${job.command})`.slice(0, 128),
      stoppable: true,
    };
  }

  confirm(id: string): void {
    const held = this.waiting.get(id);
    this.waiting.set(id, "confirmed");
    if (Array.isArray(held)) for (const report of held) this.send(report);
  }

  drop(id: string): void {
    this.waiting.delete(id);
    this.buffered.delete(id);
  }

  /** Output arrives in bursts: batched, then sent. */
  output(id: string, text: string): void {
    if (!this.waiting.has(id) || text === "") return;
    this.buffered.set(id, (this.buffered.get(id) ?? "") + text);
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  end(job: Job): void {
    if (!this.waiting.has(job.id)) return;
    this.flush();
    this.send({ jobId: job.id, status: STATUS[job.status], exitCode: job.exitCode });
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (const [id, text] of this.buffered)
      for (let at = 0; at < text.length; at += PIECE)
        this.send({ jobId: id, append: text.slice(at, at + PIECE) });
    this.buffered.clear();
  }

  private send(report: JobReport): void {
    const held = this.waiting.get(report.jobId);
    if (Array.isArray(held)) held.push(report);
    else if (held === "confirmed") this.notify(report);
  }
}
