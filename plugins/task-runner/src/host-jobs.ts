import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";
import { textOf, type Job, type Status } from "./jobs.ts";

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

/** The task a tray entry shows: an entry added by a later session is `<job>~<n>`. */
export const jobOf = (hostId: string): string => hostId.split("~", 1)[0] ?? hostId;

/**
 * The tasks shown in the host's Jobs tray: each is registered with one effect while a call is
 * running, and everything after (output, the end) is reported between calls. A service can have
 * one entry per session that attached to it; each gets the output so far, then the live output. Reports that come before
 * the host has confirmed the registration wait, and are dropped if the host refuses it.
 */
export class HostJobs {
  private readonly waiting = new Map<string, JobReport[] | "confirmed">();
  private readonly buffered = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private attachments = 0;

  constructor(
    private readonly notify: Notify,
    private readonly flushMs = 250,
  ) {}

  /** The effect that puts a task in the tray: `id` is the entry's name there. `attach` adds the output so far. */
  effect(job: Job, attach = false): { id: string; effect: PluginHostEffectSpec } {
    const id = attach ? `${job.id}~${++this.attachments}` : job.id;
    const earlier = attach
      ? `[reattached to ${job.service ?? job.id}; output so far]\n${textOf(job.stdout)}${textOf(job.stderr)}`
      : "";
    const held: JobReport[] = [];
    for (let at = 0; at < earlier.length; at += PIECE)
      held.push({ jobId: id, append: earlier.slice(at, at + PIECE) });
    this.waiting.set(id, held);
    return {
      id,
      effect: {
        kind: "job.register",
        jobId: id,
        title: `${job.service ?? job.name} (${job.command})`.slice(0, 128),
        stoppable: true,
      },
    };
  }

  private entries(job: string): string[] {
    return [...this.waiting.keys()].filter((id) => jobOf(id) === job);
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
  output(job: string, text: string): void {
    if (text === "") return;
    for (const id of this.entries(job)) this.buffered.set(id, (this.buffered.get(id) ?? "") + text);
    if (this.buffered.size === 0) return;
    this.timer ??= setTimeout(() => this.flush(), this.flushMs);
    this.timer.unref();
  }

  end(job: Job): void {
    this.flush();
    for (const id of this.entries(job.id)) {
      this.send({ jobId: id, status: STATUS[job.status], exitCode: job.exitCode });
      if (this.waiting.get(id) === "confirmed") this.waiting.delete(id);
    }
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
