import type { FocusState } from "./format.ts";

/** A finished session stops showing "done" after this long. */
const DONE_SHOWN_MS = 10 * 60_000;

/** The pomodoro timer: an end time per session, no timer running. The status refreshes on events and reads the clock. */
export class Focus {
  private readonly ends = new Map<string, number>();

  start(session: string, minutes: number, now: number) {
    this.ends.set(session, now + minutes * 60_000);
  }
  /** True when a session was running or showing done. */
  stop(session: string): boolean {
    return this.ends.delete(session);
  }
  state(session: string, now: number): FocusState {
    const end = this.ends.get(session);
    if (end === undefined) return { kind: "idle" };
    if (now < end) return { kind: "running", remainingMs: end - now, end };
    if (now - end < DONE_SHOWN_MS) return { kind: "done" };
    this.ends.delete(session);
    return { kind: "idle" };
  }
}
