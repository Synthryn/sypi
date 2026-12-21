import type { PluginHostEffectSpec } from "@synthryn/sypi/sdk/host";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;
export type JobEnd = NonNullable<JobReport["status"]>;

/** The host takes 8 KiB of output a report. */
const PIECE = 4000;

/**
 * Researches shown in the host's Jobs tray: one effect registers each, and what follows (progress
 * lines, the end) is reported by notification. Reports made before the host confirmed the
 * registration wait, and are dropped if the host refuses it.
 */
export class HostJobs {
  private readonly waiting = new Map<string, JobReport[] | "confirmed">();

  constructor(private readonly notify: Notify) {}

  /** The effect that puts a research in the tray. */
  effect(jobId: string, title: string): PluginHostEffectSpec {
    this.waiting.set(jobId, []);
    return { kind: "job.register", jobId, title: title.slice(0, 128), stoppable: true };
  }

  confirm(jobId: string): void {
    const held = this.waiting.get(jobId);
    this.waiting.set(jobId, "confirmed");
    if (Array.isArray(held)) for (const report of held) this.send(report);
  }

  drop(jobId: string): void {
    this.waiting.delete(jobId);
  }

  output(jobId: string, text: string): void {
    for (let at = 0; at < text.length; at += PIECE)
      this.send({ jobId, append: text.slice(at, at + PIECE) });
  }

  end(jobId: string, status: JobEnd): void {
    this.send({ jobId, status, exitCode: status === "exited" ? 0 : null });
    this.waiting.delete(jobId);
  }

  private send(report: JobReport): void {
    const held = this.waiting.get(report.jobId);
    if (Array.isArray(held)) held.push(report);
    else if (held === "confirmed") this.notify(report);
  }
}
