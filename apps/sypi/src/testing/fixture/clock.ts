/** Time as the fixture sees it; tests inject a manual clock so output never depends on wall time. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface ManualClock extends Clock {
  /** Move time forward, firing due timers in (time, creation) order. */
  advance(ms: number): Promise<void>;
  /** Fire every pending timer, including ones created while draining. */
  drain(): Promise<void>;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

export function manualClock(start = 0): ManualClock {
  let current = start;
  let sequence = 0;
  const timers: { due: number; order: number; fire: () => void }[] = [];

  const fireNext = async (limit: number): Promise<boolean> => {
    const next = timers
      .filter((timer) => timer.due <= limit)
      .toSorted((a, b) => a.due - b.due || a.order - b.order)[0];
    if (next === undefined) return false;
    timers.splice(timers.indexOf(next), 1);
    current = Math.max(current, next.due);
    next.fire();
    await settle();
    return true;
  };

  return {
    now: () => current,
    sleep: (ms) =>
      new Promise((resolve) => {
        timers.push({ due: current + Math.max(0, ms), order: sequence++, fire: resolve });
      }),
    async advance(ms) {
      const target = current + ms;
      await settle();
      while (await fireNext(target)) {
        // each fired timer may schedule the next
      }
      current = target;
    },
    async drain() {
      await settle();
      while (await fireNext(Number.POSITIVE_INFINITY)) {
        // keep going until nothing is scheduled
      }
    },
  };
}
