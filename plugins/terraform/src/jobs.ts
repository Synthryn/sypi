import { spawn, type ChildProcess } from "node:child_process";
import { clean, killGroup } from "./cli.ts";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

/** How a job ended. */
export interface Finish {
  readonly status: "exited" | "failed" | "cancelled" | "timed_out";
  readonly code: number | null;
  /** The end of what it printed. */
  readonly output: string;
}

/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;

interface Run {
  readonly child: ChildProcess;
  pending: string;
  seen: string;
  ended: boolean;
  stopped: boolean;
  timedOut: boolean;
  timer: NodeJS.Timeout | undefined;
}

/**
 * Applies: each is a program run registered with the host's Jobs tray. A stop (the tray's, the time limit
 * or the plugin ending) is an interrupt, never a kill: Terraform finishes what is in flight and
 * releases the state lock.
 */
export class Jobs {
  private readonly runs = new Map<string, Run>();
  private serial = 0;
  notify: Notify = () => undefined;

  constructor(private readonly flushMs = 250) {}

  /** The id the host's registration will use. */
  next(): string {
    return `t${++this.serial}`;
  }

  running(): number {
    return [...this.runs.values()].filter((run) => !run.ended).length;
  }

  /** Starts `argv` as job `id` (already registered with the host); resolves when it ends. */
  start(
    id: string,
    argv: readonly string[],
    options: { env: NodeJS.ProcessEnv; cwd: string; limitMs: number; keepChars: number },
  ): Promise<Finish> {
    const { promise, resolve } = Promise.withResolvers<Finish>();
    const [program = "", ...rest] = argv;
    const child = spawn(program, rest, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const run: Run = {
      child,
      pending: "",
      seen: "",
      ended: false,
      stopped: false,
      timedOut: false,
      timer: undefined,
    };
    this.runs.set(id, run);
    const output = (text: string) => {
      if (text === "") return;
      run.seen = (run.seen + text).slice(-options.keepChars);
      run.pending += text;
      run.timer ??= setTimeout(() => this.flush(id, run), this.flushMs);
      run.timer.unref();
    };
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => output(clean(chunk)));
    const limit = setTimeout(() => {
      run.timedOut = true;
      killGroup(child, "SIGINT");
    }, options.limitMs);
    limit.unref();
    const end = (status: Finish["status"], code: number | null) => {
      if (run.ended) return;
      clearTimeout(limit);
      this.flush(id, run);
      run.ended = true;
      this.notify({ jobId: id, status, exitCode: code });
      this.runs.delete(id);
      resolve({ status, code, output: run.seen });
    };
    child.once("error", (error) => {
      output(`${error.message}\n`);
      end("failed", null);
    });
    child.once("close", (code) =>
      end(run.timedOut ? "timed_out" : run.stopped ? "cancelled" : "exited", code),
    );
    return promise;
  }

  /** The person stopped it in the Jobs tray. */
  stop(id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.ended) return false;
    run.stopped = true;
    killGroup(run.child, "SIGINT");
    return true;
  }

  /** The plugin is ending: running applies are interrupted, not killed. */
  shutdown(): void {
    for (const run of this.runs.values()) if (!run.ended) killGroup(run.child, "SIGINT");
  }

  private flush(id: string, run: Run): void {
    clearTimeout(run.timer);
    run.timer = undefined;
    for (let at = 0; at < run.pending.length; at += PIECE)
      this.notify({ jobId: id, append: run.pending.slice(at, at + PIECE) });
    run.pending = "";
  }
}
