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

/** Steps of a streaming reply: at most 25 a second, however fast its text arrives. */
export const STREAM_MS = 40;

const streamJobs = new Set<() => void>();
let streamTimer: ReturnType<typeof setTimeout> | undefined;

/** `onFrame` for streamed text: its arrival and its reveal share one slower step, so one draw. */
export function onStreamFrame(job: () => void): () => void {
  streamJobs.add(job);
  streamTimer ??= setTimeout(() => {
    streamTimer = undefined;
    const due = [...streamJobs];
    streamJobs.clear();
    for (const one of due) one();
  }, STREAM_MS);
  return () => {
    streamJobs.delete(job);
    if (streamJobs.size === 0 && streamTimer !== undefined) {
      clearTimeout(streamTimer);
      streamTimer = undefined;
    }
  };
}

/** How often the settings files and the theme folder are looked at. */
export const POLL_MS = 2000;

/** Each running poll's check, and the canceller of its timer while the terminal has focus. */
const polls = new Map<() => void, (() => void) | undefined>();
let focused = true;
/** Each period asked for by a running poll. */
const periods = new Map<() => void, number>();

/**
 * `everyShared` for a look at files on disk: it rests while the terminal is unfocused and looks once
 * when focus returns. Returns a canceller.
 */
export function pollShared(job: () => void, ms = POLL_MS): () => void {
  const check = (): void => job();
  periods.set(check, ms);
  polls.set(check, focused ? everyShared(ms, check) : undefined);
  return () => {
    polls.get(check)?.();
    polls.delete(check);
    periods.delete(check);
  };
}

/** The terminal gained or lost focus. */
export function setPollFocus(next: boolean): void {
  if (next === focused) return;
  focused = next;
  for (const [check, stop] of polls) {
    stop?.();
    polls.set(check, next ? everyShared(periods.get(check) ?? POLL_MS, check) : undefined);
    if (next) check();
  }
}

const intervals = new Map<
  number,
  { readonly jobs: Set<() => void>; readonly timer: ReturnType<typeof setInterval> }
>();

/**
 * Runs `job` every `ms`. All jobs of one period share one timer, so clocks and polls wake the
 * process once between them. Returns a canceller; the timer goes with its last job.
 */
export function everyShared(ms: number, job: () => void): () => void {
  let shared = intervals.get(ms);
  if (shared === undefined) {
    const members = new Set<() => void>();
    const interval = setInterval(() => {
      for (const one of members) one();
    }, ms);
    interval.unref?.();
    shared = { jobs: members, timer: interval };
    intervals.set(ms, shared);
  }
  const own = shared;
  const member = (): void => job();
  own.jobs.add(member);
  return () => {
    if (!own.jobs.delete(member) || own.jobs.size > 0) return;
    clearInterval(own.timer);
    intervals.delete(ms);
  };
}
