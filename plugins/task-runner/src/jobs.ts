import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";
import type { Task } from "./discover.ts";

/** A refusal before anything started. */
export class Refusal extends Error {}

export type Status = "running" | "exited" | "stopped" | "timed_out" | "failed";

export interface Job {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  /** The command line, as the user would type it. */
  readonly command: string;
  readonly session: string;
  readonly startedAt: number;
  endedAt: number | null;
  status: Status;
  exitCode: number | null;
  signal: string | null;
  truncated: boolean;
  /** Whether the model has been told how it ended. */
  announced: boolean;
  stdout: Buffer;
  stderr: Buffer;
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".cargo/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
];

/** The environment a task gets: a fixed one, so the runtime's own variables and credentials are not handed on. */
export function taskEnv(workspace: string, config: Configuration): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [
      join(workspace, "node_modules", ".bin"),
      ...config.path,
      dirname(process.execPath),
      process.env["PATH"],
      ...DEFAULT_PATH,
    ]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

const KEEP_FINISHED = 30;
const GRACE_MS = 2000;

/** The text of a captured stream: terminal escapes removed, a cut multi-byte start dropped. */
export const textOf = (bytes: Buffer): string =>
  stripVTControlCharacters(bytes.toString("utf8")).replace(/^\uFFFD+/u, "");

/** Tasks started here: they outlive the call that started them and are stopped with the plugin. */
export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private readonly children = new Map<string, ChildProcess>();
  private readonly waiters = new Map<string, Set<() => void>>();
  /** Jobs a person or the model asked to stop, so a signal exit reads as stopped rather than exited. */
  private readonly stopRequested = new Set<string>();
  private serial = 0;
  /** Told of output as it arrives and of each task's end; the plugin shows them in the host's Jobs tray. */
  onOutput: ((job: Job, text: string) => void) | undefined;
  onEnd: ((job: Job) => void) | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }
  /** Jobs of a session, oldest first. */
  list(session: string): Job[] {
    return [...this.jobs.values()].filter((job) => job.session === session);
  }
  /** The task's latest job in any session. */
  last(taskId: string): Job | undefined {
    return [...this.jobs.values()].findLast((job) => job.taskId === taskId);
  }
  running(): number {
    return [...this.jobs.values()].filter((job) => job.status === "running").length;
  }

  start(task: Task, argv: readonly string[], config: Configuration, session: string): Job {
    if (this.running() >= config.maxRunning)
      throw new Refusal(
        `${config.maxRunning} tasks are already running. Stop one (tasks.stop) or wait for it to finish.`,
      );
    const [program = "", ...rest] = argv;
    const job: Job = {
      id: `t${++this.serial}`,
      taskId: task.id,
      name: task.name,
      command: argv
        .map((part) => (/^[\w@%+=:,./-]+$/u.test(part) ? part : JSON.stringify(part)))
        .join(" "),
      session,
      startedAt: this.clock(),
      endedAt: null,
      status: "running",
      exitCode: null,
      signal: null,
      truncated: false,
      announced: false,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    };
    this.jobs.set(job.id, job);
    this.prune();
    const child = spawn(program, rest, {
      cwd: this.workspace,
      env: taskEnv(this.workspace, config),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    this.children.set(job.id, child);
    const keep = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
      const joined = Buffer.concat([job[stream], chunk]);
      if (joined.length > config.outputBytes) job.truncated = true;
      job[stream] = joined.subarray(-config.outputBytes);
    };
    child.stdout?.on("data", keep("stdout"));
    child.stderr?.on("data", keep("stderr"));
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (chunk: Buffer) => this.onOutput?.(job, textOf(chunk)));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.signal(job.id, "SIGTERM");
    }, config.timeoutSeconds * 1000);
    child.once("error", (error: NodeJS.ErrnoException) => {
      job.stderr = Buffer.from(
        error.code === "ENOENT" ? `${program}: command not found` : error.message,
      );
      this.onOutput?.(job, `${textOf(job.stderr)}\n`);
      this.end(job, timer, "failed", null, null);
    });
    child.once("close", (code, signal) => {
      const stopped = this.stopRequested.has(job.id);
      this.end(job, timer, timedOut ? "timed_out" : stopped ? "stopped" : "exited", code, signal);
    });
    return job;
  }

  private end(
    job: Job,
    timer: NodeJS.Timeout,
    status: Status,
    exitCode: number | null,
    signal: string | null,
  ) {
    if (job.status !== "running") return;
    clearTimeout(timer);
    Object.assign(job, { status, exitCode, signal, endedAt: this.clock() });
    this.children.delete(job.id);
    this.onEnd?.(job);
    for (const wake of this.waiters.get(job.id) ?? []) wake();
    this.waiters.delete(job.id);
  }

  private signal(id: string, signal: NodeJS.Signals) {
    const child = this.children.get(id);
    if (!child?.pid) return;
    try {
      // A negative pid is the task's whole process group, so a script's children stop with it.
      process.kill(process.platform === "win32" ? child.pid : -child.pid, signal);
    } catch {
      child.kill(signal);
    }
  }

  /** Asks a running task to stop, killing it if it ignores that. Returns false when it was not running. */
  stop(id: string): boolean {
    const child = this.children.get(id);
    if (!child) return false;
    this.stopRequested.add(id);
    this.signal(id, "SIGTERM");
    setTimeout(() => this.signal(id, "SIGKILL"), GRACE_MS).unref();
    return true;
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
    for (const id of this.children.keys()) this.signal(id, "SIGKILL");
  }

  private prune() {
    const finished = [...this.jobs.values()].filter((job) => job.status !== "running");
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)))
      this.jobs.delete(job.id);
  }
}
