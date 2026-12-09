import { spawn, type ChildProcess } from "node:child_process";
import { connect } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";
import type { Task } from "./discover.ts";

/** A refusal before anything started. */
export class Refusal extends Error {}

/** What says a started service is up: a line of its output, or a local port accepting connections. */
export interface ReadyProbe {
  readonly log: RegExp | null;
  readonly port: number | null;
}

/** Whether something accepts connections on a local port. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(500, () => done(false));
  });
}

export type Status = "running" | "exited" | "stopped" | "timed_out" | "failed";

export interface Job {
  readonly id: string;
  readonly taskId: string;
  readonly name: string;
  /** The command line, as the user would type it. */
  readonly command: string;
  readonly session: string;
  /** What was run, so a service can be restarted as it was. */
  readonly argv: readonly string[];
  /** The name the task was given as a service (reachable from any session while the runtime lives), else null. */
  service: string | null;
  /** Sessions whose Jobs tray lists this task. */
  readonly shown: Set<string>;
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
function taskEnv(workspace: string, config: Configuration): NodeJS.ProcessEnv {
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
/** A service name: short, one word, and never an id (`t12`) it could be mistaken for. */
const SERVICE_NAME = /^(?!t\d+$)[A-Za-z0-9][\w.-]{0,31}$/u;

/** The text of a captured stream: terminal escapes removed, a cut multi-byte start dropped. */
export const textOf = (bytes: Buffer): string =>
  stripVTControlCharacters(bytes.toString("utf8")).replace(/^\uFFFD+/u, "");

/** Tasks started here: they outlive the call that started them and are stopped with the plugin. */
export class Jobs {
  private readonly jobs = new Map<string, Job>();
  private readonly children = new Map<string, ChildProcess>();
  private readonly waiters = new Map<string, Set<() => void>>();
  /** The timeout of each running task that has one; a service has none. */
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Jobs a person or the model asked to stop, so a signal exit reads as stopped rather than exited. */
  private readonly stopRequested = new Set<string>();
  /** Stopped jobs whose process group is still to be killed after the grace: pid and timer by job id. */
  private readonly pendingReap = new Map<string, { pid: number; timer: NodeJS.Timeout }>();
  private serial = 0;
  /** Told of output as it arrives and of each task's end; the plugin shows them in the host's Jobs tray. */
  onOutput: ((job: Job, text: string) => void) | undefined;
  onEnd: ((job: Job) => void) | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
    private readonly graceMs: number = GRACE_MS,
  ) {}

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }
  /** Jobs of a session, oldest first. */
  list(session: string): Job[] {
    return [...this.jobs.values()].filter((job) => job.session === session);
  }
  /**
   * The job a call names, by id or by service name: a session's own jobs, and services of any
   * session. Anything else is not visible to it.
   */
  resolve(ref: string, session: string): Job | undefined {
    const byId = this.jobs.get(ref);
    if (byId && (byId.session === session || byId.service !== null)) return byId;
    return [...this.jobs.values()].findLast((job) => job.service === ref);
  }
  /** Services in any session, oldest first. */
  services(): Job[] {
    return [...this.jobs.values()].filter((job) => job.service !== null);
  }
  /** The task's latest job in any session. */
  last(taskId: string): Job | undefined {
    return [...this.jobs.values()].findLast((job) => job.taskId === taskId);
  }
  running(): number {
    return [...this.jobs.values()].filter((job) => job.status === "running").length;
  }

  /** A valid, unused service name derived from a task name. */
  nameFor(base: string): string {
    let stem = base.replace(/[^\w.-]+/gu, "-").replace(/^[^A-Za-z0-9]+/u, "") || "task";
    stem = stem.slice(0, 28);
    const taken = new Set(
      this.services()
        .filter((j) => j.status === "running")
        .map((j) => j.service),
    );
    for (let n = 1; ; n++) {
      const name = n === 1 ? stem : `${stem}-${n}`;
      if (!taken.has(name) && SERVICE_NAME.test(name)) return name;
    }
  }

  /** Gives a running task a name that outlives its session: the task becomes a service. */
  promote(id: string, name: string, config: Configuration): Job {
    const job = this.jobs.get(id);
    if (!config.services) throw new Refusal("Services are turned off in the task runner settings.");
    if (!job || job.status !== "running") throw new Refusal(`${id} is not a running task.`);
    if (job.service !== null) throw new Refusal(`${id} is already the service ${job.service}.`);
    if (!SERVICE_NAME.test(name))
      throw new Refusal(
        "A service name is 1 to 32 letters, digits, dots, dashes or underscores, and not like t12.",
      );
    this.claim(name, config);
    job.service = name;
    // A service runs until it is stopped, not until the task timeout.
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    return job;
  }

  /** Refuses a name already held by a running service, or one service too many. */
  private claim(name: string, config: Configuration) {
    const running = this.services().filter((job) => job.status === "running");
    if (running.some((job) => job.service === name))
      throw new Refusal(`A service named ${name} is already running.`);
    if (running.length >= config.maxServices)
      throw new Refusal(
        `${config.maxServices} services are already running. Stop one (tasks.stop) first.`,
      );
  }

  /** Stops the session's tasks that are not services; the session is over. */
  endSession(session: string): void {
    for (const job of this.jobs.values())
      if (job.session === session && job.status === "running" && job.service === null)
        this.stop(job.id);
  }

  /** Starts a task; with `service` it is named from the start and has no timeout. */
  start(
    task: Pick<Task, "id" | "name"> & Partial<Task>,
    argv: readonly string[],
    config: Configuration,
    session: string,
    service: string | null = null,
  ): Job {
    if (service !== null) this.claim(service, config);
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
      argv,
      service,
      shown: new Set(),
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
    // A service has no timeout; a task named a service later has its timer cleared by `promote`.
    if (service === null)
      this.timers.set(
        job.id,
        setTimeout(() => {
          timedOut = true;
          this.stop(job.id);
        }, config.timeoutSeconds * 1000),
      );
    child.once("error", (error: NodeJS.ErrnoException) => {
      job.stderr = Buffer.from(
        error.code === "ENOENT" ? `${program}: command not found` : error.message,
      );
      this.onOutput?.(job, `${textOf(job.stderr)}\n`);
      this.end(job, "failed", null, null);
    });
    child.once("close", (code, signal) => {
      const stopped = this.stopRequested.has(job.id);
      this.end(job, timedOut ? "timed_out" : stopped ? "stopped" : "exited", code, signal);
    });
    return job;
  }

  private end(job: Job, status: Status, exitCode: number | null, signal: string | null) {
    if (job.status !== "running") return;
    clearTimeout(this.timers.get(job.id));
    this.timers.delete(job.id);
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

  /** Kills what is left of a task's process group. */
  private kill(pid: number | undefined) {
    if (!pid) return;
    try {
      process.kill(process.platform === "win32" ? pid : -pid, "SIGKILL");
    } catch {
      // The group is gone already.
    }
  }

  /** Kills a stopped job's leftover group now, instead of at the end of the grace. */
  reap(id: string) {
    const pending = this.pendingReap.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingReap.delete(id);
    this.kill(pending.pid);
  }

  /** Asks a running task to stop, killing it if it ignores that. Returns false when it was not running. */
  stop(id: string): boolean {
    const child = this.children.get(id);
    if (!child) return false;
    this.stopRequested.add(id);
    this.signal(id, "SIGTERM");
    // After the grace the whole process group is killed, even if the task itself already exited:
    // anything it started that ignored the stop must not outlive it.
    const { pid } = child;
    if (pid && !this.pendingReap.has(id)) {
      const timer = setTimeout(() => this.reap(id), this.graceMs);
      timer.unref();
      this.pendingReap.set(id, { pid, timer });
    }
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

  /**
   * Waits until the probe holds, checking every 200 ms; false when the task ends, the time is up or
   * the signal fires first.
   */
  async waitReady(
    id: string,
    probe: ReadyProbe,
    ms: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const deadline = this.clock() + ms;
    for (;;) {
      const job = this.jobs.get(id);
      if (!job) return false;
      if (probe.log?.test(textOf(Buffer.concat([job.stdout, job.stderr])))) return true;
      if (probe.port !== null && (await listening(probe.port))) return true;
      const left = deadline - this.clock();
      if (job.status !== "running" || left <= 0 || signal?.aborted) return false;
      await this.wait(id, Math.min(200, left), signal);
    }
  }

  /** Stops everything still running; the plugin is going away. */
  shutdown() {
    for (const id of this.children.keys()) this.signal(id, "SIGKILL");
    for (const id of this.pendingReap.keys()) this.reap(id);
  }

  private prune() {
    const finished = [...this.jobs.values()].filter((job) => job.status !== "running");
    for (const job of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED)))
      this.jobs.delete(job.id);
  }
}
