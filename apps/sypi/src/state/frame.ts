/** One frame of the client: a little over 1000 / 60 ms, so no more than 60 frames a second. */
export const FRAME_MS = 17;

const jobs = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function run(): void {
  timer = undefined;
  const due = [...jobs];
  jobs.clear();
  for (const job of due) job();
}

/**
 * Runs `job` at the next frame. Every state change that drives a redraw (queued runtime events,
 * animation steps) goes through here, so changes that arrive within one frame share one draw and
 * draws stay at least `FRAME_MS` apart. The timer exists only while a job waits. Returns a canceller.
 */
export function onFrame(job: () => void): () => void {
  jobs.add(job);
  timer ??= setTimeout(run, FRAME_MS);
  return () => {
    jobs.delete(job);
    if (jobs.size === 0 && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
