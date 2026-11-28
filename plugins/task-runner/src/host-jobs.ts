import type { PluginHostEffectSpec } from "sypi/sdk/host";
import type { Job, Status } from "./jobs.ts";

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
/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;

/**
 * The tasks shown in the host's Jobs tray: each is registered with one effect while a call is
 * running, and everything after (output, the end) is reported between calls. Reports that come before
 * the host has confirmed the registration wait, and are dropped if the host refuses it.
 */
export class HostJobs {
  private readonly waiting = new Map<string, JobReport[] | "confirmed">();
  private readonly buffered = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly notify: Notify,
    private readonly flushMs = 250,
  ) {}

  /** The effect that puts a task in the tray. */
  effect(job: Job): PluginHostEffectSpec {
    this.waiting.set(job.id, []);
    return {
      kind: "job.register",
      jobId: job.id,
      title: `${job.name} (${job.command})`.slice(0, 128),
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

  /** The host's name for a task's output, which arrives in bursts: batched, then sent. */
  output(id: string, text: string): void {
    if (!this.waiting.has(id) || text === "") return;
    this.buffered.set(id, (this.buffered.get(id) ?? "") + text);
    this.timer ??= setTimeout(() => this.flush(), this.flushMs);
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
    for (const [id, text] of this.buffered) {
      for (let at = 0; at < text.length; at += PIECE)
        this.send({ jobId: id, append: text.slice(at, at + PIECE) });
    }
    this.buffered.clear();
  }

  private send(report: JobReport): void {
    const held = this.waiting.get(report.jobId);
    if (Array.isArray(held)) held.push(report);
    else if (held === "confirmed") this.notify(report);
  }
}
