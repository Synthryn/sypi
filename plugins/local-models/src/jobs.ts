import type { Host } from "./host.ts";

/** What the plugin tells the host about a job it registered (`plugin.job.update`). */
export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

export interface Job {
  append(text: string): void;
  end(status: "ok" | "partial" | "failed"): void;
}

const IDLE: Job = { append() {}, end() {} };

/**
 * A pull shown in the host's Jobs tray: registered with one effect while the pull's call is
 * running, then reported on until it ends. A host that refuses the registration leaves the pull as it was.
 */
export class Jobs {
  private serial = 0;
  constructor(
    private readonly host: Host,
    private readonly notify: Notify,
  ) {}

  async start(
    occurrenceId: string,
    title: string,
    shown: boolean,
  ): Promise<{ id: string; job: Job }> {
    const id = `pull-${++this.serial}`;
    if (!shown) return { id: "", job: IDLE };
    try {
      const result = await this.host.effect(
        occurrenceId,
        { kind: "job.register", jobId: id, title: title.slice(0, 128), stoppable: false },
        5000,
      );
      if (result.status !== "completed") return { id: "", job: IDLE };
    } catch {
      return { id: "", job: IDLE };
    }
    this.notify({ jobId: id, status: "running" });
    return {
      id,
      job: {
        append: (text) => this.notify({ jobId: id, append: text.slice(0, 4000) }),
        end: (status) =>
          this.notify({
            jobId: id,
            status: status === "ok" ? "exited" : status === "partial" ? "timed_out" : "failed",
            exitCode: status === "ok" ? 0 : 1,
          }),
      },
    };
  }
}
