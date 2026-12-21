import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { clean, killGroup } from "./cli.ts";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;
const GRACE_MS = 2000;

interface Run {
  readonly id: string;
  readonly child: ChildProcess;
  /** Reports before the host confirmed the registration wait here. */
  held: JobReport[] | "confirmed";
  pending: string;
  /** The last, unfinished line of output. */
  partial: string;
  readonly filter: (line: string) => string | undefined;
  /** Everything printed so far (the first lines go back to the caller). */
  seen: string;
  ended: boolean;
  stopped: boolean;
  timedOut: boolean;
  timer: NodeJS.Timeout | undefined;
}

/** Followed logs: each is a client process registered with the host's Jobs tray while it runs. */
export class Follows {
  private readonly runs = new Map<string, Run>();
  private serial = 0;
  notify: Notify = () => undefined;

  constructor(private readonly flushMs = 250) {}

  running(): number {
    return [...this.runs.values()].filter((run) => !run.ended).length;
  }

  /** Starts `argv`; the returned effect registers it in the tray, `confirm` or `drop` follows its answer. */
  start(
    argv: readonly string[],
    env: NodeJS.ProcessEnv,
    cwd: string,
    title: string,
    seconds: number,
    filter: (line: string) => string | undefined = (line) => line,
  ): { id: string; effect: PluginHostEffectSpec } {
    const [program = "", ...rest] = argv;
    const id = `c${++this.serial}`;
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
      partial: "",
      filter,
      seen: "",
      ended: false,
      stopped: false,
      timedOut: false,
      timer: undefined,
    };
    this.runs.set(id, run);
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk: Buffer) => this.lines(run, clean(chunk)));
    const limit = setTimeout(() => {
      run.timedOut = true;
      killGroup(child, "SIGTERM");
    }, seconds * 1000);
    limit.unref();
    child.once("error", (error) => {
      this.lines(run, `${error.message}\n`);
      this.end(run, limit, "failed", null);
    });
    child.once("close", (code) =>
      this.end(run, limit, run.timedOut ? "timed_out" : run.stopped ? "cancelled" : "exited", code),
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
  }

  /** What the process printed so far, after waiting up to `ms` for it to say something or end. */
  async preview(id: string, ms: number): Promise<{ text: string; ended: boolean }> {
    const end = Date.now() + ms;
    let settled: number | undefined;
    for (;;) {
      const run = this.runs.get(id);
      if (!run) return { text: "", ended: true };
      const now = Date.now();
      if (run.seen !== "") settled ??= now + 150;
      if (run.ended || now >= end || (settled !== undefined && now >= settled))
        return { text: run.seen, ended: run.ended };
      await sleep(25);
    }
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

  /** Whole lines pass the filter; the unfinished one waits for its end. */
  private lines(run: Run, text: string): void {
    const parts = (run.partial + text).split("\n");
    run.partial = parts.pop() ?? "";
    if (run.partial.length > 8000) {
      parts.push(run.partial);
      run.partial = "";
    }
    this.output(
      run,
      parts
        .map((line) => run.filter(line.replace(/\r$/u, "")))
        .flatMap((line) => (line === undefined ? [] : [`${line}\n`]))
        .join(""),
    );
  }

  private output(run: Run, text: string): void {
    if (text === "") return;
    run.seen = (run.seen + text).slice(-24000);
    run.pending += text;
    run.timer ??= setTimeout(() => this.flush(run), this.flushMs);
    run.timer.unref();
  }

  private flush(run: Run): void {
    clearTimeout(run.timer);
    run.timer = undefined;
    for (let at = 0; at < run.pending.length; at += PIECE)
      this.send(run, { jobId: run.id, append: run.pending.slice(at, at + PIECE) });
    run.pending = "";
  }

  private end(
    run: Run,
    limit: NodeJS.Timeout,
    status: NonNullable<JobReport["status"]>,
    exitCode: number | null,
  ) {
    if (run.ended) return;
    clearTimeout(limit);
    if (run.partial !== "") this.lines(run, "\n");
    this.flush(run);
    run.ended = true;
    this.send(run, { jobId: run.id, status, exitCode });
  }

  private send(run: Run, report: JobReport): void {
    if (Array.isArray(run.held)) run.held.push(report);
    else this.notify(report);
  }
}
