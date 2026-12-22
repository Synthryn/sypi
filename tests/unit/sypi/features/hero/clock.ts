/** A client frame by hand: `tick(ms)` moves the clock and runs the job that waited for a frame. */
export function clock() {
  let at = 0;
  let job: (() => void) | undefined;
  return {
    now: () => at,
    frame: (run: () => void) => {
      job = run;
      return () => {
        if (job === run) job = undefined;
      };
    },
    waiting: () => job !== undefined,
    tick(ms: number) {
      at += ms;
      const run = job;
      job = undefined;
      run?.();
    },
  };
}
