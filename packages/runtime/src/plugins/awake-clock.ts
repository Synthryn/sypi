import { performance } from "node:perf_hooks";

/** A live host reads its clock at least once a second (`QUIET_MS`); a gap this much longer means the runtime itself was frozen (sleep, SIGSTOP, a long stall). */
const FREEZE_MS = 3_000;
/** What a frozen gap still counts for: one quiet tick. */
const QUIET_MS = 1_000;

/**
 * Milliseconds with runtime freezes left out. Neither a host nor its worker can act while the
 * runtime is frozen, so host deadlines, receipt times and idle windows read this clock; deadlines
 * handed to other components stay on the raw monotonic clock.
 */
export class AwakeClock {
  private last = performance.now();
  private skipped = 0;

  now(): number {
    const raw = performance.now();
    const gap = raw - this.last;
    if (gap - QUIET_MS > FREEZE_MS) this.skipped += gap - QUIET_MS;
    this.last = raw;
    return Math.floor(raw - this.skipped);
  }
}
