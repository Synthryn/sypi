import { performance } from "node:perf_hooks";

/** A live host reads its clock at least once a second (`QUIET_MS`); a gap this much longer means the runtime itself was frozen (sleep, SIGSTOP, a long stall). */
const FREEZE_MS = 3_000;
/** What a frozen gap still counts for: one quiet tick. */
const QUIET_MS = 1_000;

/**
 * One host's time with runtime freezes left out, in milliseconds.
 *
 * While the runtime is frozen neither the host nor its worker can act, so the
 * frozen span must not count against ping and call deadlines, receipt times or
 * idle windows. Every host-scoped deadline, receipt and tick reads this one
 * clock, so a ping answered right after a freeze is on time and a sleep does
 * not count toward an idle stop. Deadlines handed to other components (the
 * effect ledger, a caller's budget) stay on the raw monotonic clock.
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
