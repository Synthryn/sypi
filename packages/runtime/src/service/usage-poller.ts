/** The accounts a poll reads: each stored account id, and the fetch of its usage document. */
export interface UsageSource {
  ids(): readonly string[];
  limits(id: string, signal: AbortSignal): Promise<unknown>;
}

/**
 * Re-reads every account's usage document on a fixed cadence, so a limit shows and a pause is set
 * before a request meets it. Header-read limits keep flowing meanwhile. Off at 0 seconds.
 */
export class UsagePoller {
  private timer: ReturnType<typeof setInterval> | undefined;
  private seconds = 0;
  private readonly stop = new AbortController();
  private readonly source: UsageSource;
  constructor(source: UsageSource) {
    this.source = source;
  }
  setInterval(seconds: number): void {
    if (seconds === this.seconds) return;
    this.seconds = seconds;
    clearInterval(this.timer);
    this.timer = undefined;
    if (seconds === 0) return;
    this.timer = setInterval(() => void this.poll(), seconds * 1000);
    this.timer.unref();
  }
  /** One account failing (signed out, offline, an unsupported provider) never stops the others. */
  async poll(): Promise<void> {
    for (const id of this.source.ids()) {
      if (this.stop.signal.aborted) return;
      await this.source.limits(id, this.stop.signal).catch(() => undefined);
    }
  }
  close(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.stop.abort();
  }
}
