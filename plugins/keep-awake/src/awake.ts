import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { inhibitorArgv, type Inhibitor, type Start } from "./inhibit.ts";
import { settingsOf } from "./settings.ts";

/** Holds the system awake while any run is active, and only when the person turned it on. */
export class Awake {
  private readonly runs = new Set<string>();
  private hold: Inhibitor | undefined;
  private timer: NodeJS.Timeout | undefined;
  constructor(
    private readonly configuration: (occurrenceId: string) => Promise<unknown>,
    private readonly start: Start,
    private readonly report: (message: string) => void,
    private readonly pid: number = process.pid,
    private readonly platform: string = process.platform,
  ) {}

  get holding(): boolean {
    return this.hold !== undefined;
  }

  async observe(occurrenceId: string, event: PluginObserverInput): Promise<void> {
    if (event.context.kind !== "operation") return;
    const key = `${event.context.scope.sessionId}/${event.context.scope.runId}`;
    if (event.phase === "run.started") {
      const settings = settingsOf(await this.configuration(occurrenceId));
      if (settings.enabled) this.acquire(key, settings.maxHours);
    } else if (event.phase === "run.stopped" || event.phase === "run.settled") {
      this.runs.delete(key);
      if (this.runs.size === 0) this.release();
    }
  }

  private acquire(key: string, hours: number): void {
    this.runs.add(key);
    if (this.hold) return;
    const argv = inhibitorArgv(this.platform, this.pid);
    if (!argv) return;
    this.hold = this.start(argv, (reason) => {
      this.hold = undefined;
      this.report(reason);
    });
    this.timer = setTimeout(() => {
      this.runs.clear();
      this.release();
    }, hours * 3_600_000);
    this.timer.unref();
  }

  /** Lets the system sleep again; safe to call when nothing is held. */
  release(): void {
    clearTimeout(this.timer);
    this.hold?.stop();
    this.hold = undefined;
    this.timer = undefined;
  }
}
