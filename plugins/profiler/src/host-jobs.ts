export interface JobReport {
  readonly jobId: string;
  readonly status?: "running" | "exited" | "failed" | "cancelled" | "timed_out";
  readonly exitCode?: number | null;
  readonly append?: string;
}
export type Notify = (report: JobReport) => void;

/** Output goes to the host in pieces this big or smaller (the host takes 8 KiB a report). */
const PIECE = 4000;

/**
 * What a run tells the host's Jobs tray: its output in bursts (batched, so a chatty command is not a
 * flood) and its end. The timer exists only while output waits to be sent.
 */
export class JobFeed {
  private buffered = "";
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly jobId: string,
    private readonly notify: Notify,
    private readonly flushMs = 250,
  ) {}

  output(text: string): void {
    if (text === "") return;
    this.buffered += text;
    this.timer ??= setTimeout(() => this.flush(), this.flushMs);
    this.timer.unref();
  }

  end(status: NonNullable<JobReport["status"]>, exitCode: number | null): void {
    this.flush();
    this.notify({ jobId: this.jobId, status, exitCode });
  }

  private flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    for (let at = 0; at < this.buffered.length; at += PIECE)
      this.notify({ jobId: this.jobId, append: this.buffered.slice(at, at + PIECE) });
    this.buffered = "";
  }
}
