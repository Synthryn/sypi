import type { WakeTimers } from "../../../../packages/runtime/src/wake/wakes.ts";

/** A clock and timer the test moves by hand; `pending` is how many timers wait. */
export function fakeTimers(start = 1_000_000) {
  let now = start;
  let serial = 0;
  const waiting = new Map<number, { at: number; run: () => void }>();
  const log: number[] = [];
  const timers: WakeTimers = {
    now: () => now,
    set(run, ms) {
      const id = ++serial;
      log.push(ms);
      waiting.set(id, { at: now + ms, run });
      return id;
    },
    clear: (handle) => void waiting.delete(handle as number),
  };
  return {
    timers,
    /** The delay of every timer ever set. */
    delays: log,
    get pending() {
      return waiting.size;
    },
    /** Moves the clock and runs the timers that came due, earliest first. */
    advance(ms: number) {
      now += ms;
      for (;;) {
        const due = [...waiting]
          .filter(([, timer]) => timer.at <= now)
          .toSorted((a, b) => a[1].at - b[1].at)[0];
        if (due === undefined) return;
        waiting.delete(due[0]);
        due[1].run();
      }
    },
    now: () => now,
  };
}
