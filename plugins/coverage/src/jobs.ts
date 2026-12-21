import { spawn, type ChildProcess } from "node:child_process";
import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { clean, killGroup } from "./exec.ts";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}

/** The last run of the coverage command, for the panel. */
export interface Last {
  readonly id: string;
  status: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  exitCode: number | null;
  readonly startedAt: number;
  /** The end of what it printed. */
  tail: string;
}

/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;
const GRACE_MS = 2000;

interface Run {
  readonly id: string;
  readonly child: ChildProcess;
  /** Reports before the host confirmed the registration wait here. */
  held: JobReport[] | "confirmed";
  pending: string;
  timer: NodeJS.Timeout | undefined;
  ended: boolean;
  stopped: boolean;
  timedOut: boolean;
}

/** The coverage command as a job in the host's Jobs tray; one at a time. */
export class Jobs {
  private readonly runs = new Map<string, Run>();
  private serial = 0;
  last: Last | undefined;
  notify: (report: JobReport) => void = () => undefined;

  constructor(private readonly flushMs = 250) {}

  running(): boolean {
    return [...this.runs.values()].some((run) => !run.ended);
  }

  /** Starts `argv`; the returned effect registers it in the tray, `confirm` or `drop` follows its answer. */
  start(
    argv: readonly string[],
    env: NodeJS.ProcessEnv,
    cwd: string,
    title: string,
    seconds: number,
    now = Date.now(),
  ): { id: string; effect: PluginHostEffectSpec } {
    const [program = "", ...rest] = argv;
    const id = `cov${++this.serial}`;
    const child = spawn(program, rest, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const run: Run = {
      id,
      child,
      held: [],
      pending: "",
      timer: undefined,
      ended: false,
      stopped: false,
      timedOut: false,
    };
    const last: Last = { id, status: "running", exitCode: null, startedAt: now, tail: "" };
    this.last = last;
    this.runs.set(id, run);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => {
        const text = clean(chunk);
        last.tail = (last.tail + text).slice(-2000);
        run.pending += text;
        run.timer ??= setTimeout(() => this.flush(run), this.flushMs);
        run.timer.unref();
      });
    const limit = setTimeout(() => {
      run.timedOut = true;
      killGroup(child, "SIGTERM");
    }, seconds * 1000);
    limit.unref();
    const end = (status: NonNullable<JobReport["status"]>, code: number | null) => {
      if (run.ended) return;
      clearTimeout(limit);
      this.flush(run);
      run.ended = true;
      last.status = status;
      last.exitCode = code;
      this.send(run, { jobId: id, status, exitCode: code });
    };
    child.once("error", (error) => {
      last.tail += `${error.message}\n`;
      run.pending += `${error.message}\n`;
      end("failed", null);
    });
    child.once("close", (code) =>
      end(run.timedOut ? "timed_out" : run.stopped ? "cancelled" : "exited", code),
    );
    return {
      id,
      effect: { kind: "job.register", jobId: id, title: title.slice(0, 128), stoppable: true },
    };
  }

  confirm(id: string): void {
    const run = this.runs.get(id);
    if (!run) return;
    const held = run.held;
    run.held = "confirmed";
    if (Array.isArray(held)) for (const report of held) this.notify(report);
  }

  /** The host refused the registration: nothing would show the output, so the process is stopped. */
  drop(id: string): void {
    const run = this.runs.get(id);
    if (!run) return;
    run.ended = true;
    killGroup(run.child, "SIGKILL");
    this.runs.delete(id);
    if (this.last?.id === id) this.last = undefined;
  }

  /** The person stopped it in the Jobs tray. */
  stop(id: string): boolean {
    const run = this.runs.get(id);
    if (!run || run.ended) return false;
    run.stopped = true;
    killGroup(run.child, "SIGTERM");
    setTimeout(() => killGroup(run.child, "SIGKILL"), GRACE_MS).unref();
    return true;
  }

  shutdown(): void {
    for (const run of this.runs.values()) if (!run.ended) killGroup(run.child, "SIGKILL");
  }

  private flush(run: Run): void {
    clearTimeout(run.timer);
    run.timer = undefined;
    for (let at = 0; at < run.pending.length; at += PIECE)
      this.send(run, { jobId: run.id, append: run.pending.slice(at, at + PIECE) });
    run.pending = "";
  }

  private send(run: Run, report: JobReport): void {
    if (Array.isArray(run.held)) run.held.push(report);
    else this.notify(report);
  }
}
