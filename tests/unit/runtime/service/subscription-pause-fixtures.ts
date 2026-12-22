import type { PauseClock } from "../../../../packages/runtime/src/service/subscription-pause.ts";

export const START = Date.parse("2026-11-22T12:00:00Z");

/** A clock that only moves when the test says so. */
export function fakeClock(start: number): PauseClock & { advance(milliseconds: number): void } {
  let now = start;
  let nextId = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run, milliseconds) => {
      const id = ++nextId;
      timers.set(id, { at: now + milliseconds, run });
      return id;
    },
    clearTimeout: (timer) => void timers.delete(timer as number),
    advance(milliseconds) {
      now += milliseconds;
      for (const [id, timer] of [...timers].toSorted((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

/** Whether `promise` has resolved or rejected once the queued microtasks have run. */
export async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  const mark = () => (done = true);
  void promise.then(mark, mark);
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  return done;
}
