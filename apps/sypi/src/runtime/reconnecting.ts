import { isLasting, refusedCredential } from "./lasting.ts";

/** What tells the time and wakes the tries; a test's own moves only when the test says so. */
export interface RetryClock {
  /** The wall clock, in milliseconds. */
  now(): number;
  /** Runs `run` after `ms`, unless the returned function is called first. */
  after(ms: number, run: () => void): () => void;
}

const wallClock: RetryClock = {
  now: Date.now,
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** How a window without its runtime stands; absent from the screen's state while it has one. */
export type ReconnectState =
  | { readonly state: "trying" }
  | { readonly state: "waiting"; readonly seconds: number }
  /** It gave up: only the person starts it again. */
  | { readonly state: "ended" };

export interface Reconnecting {
  /** The connection is gone: tries at once, then after growing pauses. Nothing while it does so already. */
  begin(): void;
  /** Tries now and starts the series anew, also after it gave up. */
  tryNow(): void;
  /** Ends it for good; resolves once a try under way has let go of its connection. */
  stop(): Promise<void>;
}

const SECOND = 1_000;
/** Seconds to wait after each failed try; the last goes on. */
const PAUSES = [1, 2, 4, 8, 15, 30];
const GIVE_UP_MS = 10 * 60 * SECOND;
/** A line that takes the connection and then says nothing is given up after this. */
const ANSWER_MS = 30 * SECOND;
/** A connection lost sooner than this after the return has not held: the series goes on. */
const HOLD_MS = 60 * SECOND;
/** How often the same credential is refused before the tries end. */
const REFUSALS = 3;
/** A try younger than this is not started over for the key. */
const FRESH_MS = 5 * SECOND;
/** Two changes of the screen are at least a second apart, less what a timer may be early. */
const REDRAW_MS = 900;

const BACK =
  "[SyPi] Reconnected. A turn that was running may have been cut off; check it before you send it again.";

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Brings a window back to its runtime. One timer a second drives the series, so the countdown is
 * right and a wall clock that jumped further than the pause shows that the machine slept: the line
 * may be back then, whatever the old pause says, so the series starts anew. It ends only when the
 * connection has held for a while: a runtime that dies after each return is not started without pause.
 */
export function reconnecting(deps: {
  /** One try; resolves once the window has its session again. */
  readonly open: (signal: AbortSignal) => Promise<void>;
  readonly show: (state: ReconnectState | undefined) => void;
  readonly say: (text: string) => void;
  readonly clock?: RetryClock | undefined;
}): Reconnecting {
  const { open, show, say, clock = wallClock } = deps;
  let active = false;
  let stopped = false;
  let trying: { readonly controller: AbortController; age: number } | undefined;
  const underWay = new Set<Promise<void>>();
  let failures = 0;
  /** Since the series began, and until its next try. */
  let spent = 0;
  let left = 0;
  let seen = 0;
  let drawn = 0;
  /** When the window last came back in this series, and whether it was lost again soon after. */
  let returned = Number.NEGATIVE_INFINITY;
  let unsteady = false;
  let refused: { readonly credential: string; times: number } | undefined;
  let cancel: (() => void) | undefined;

  const draw = (state: ReconnectState | undefined): void => {
    drawn = clock.now();
    show(state);
  };
  const countdown = (): void =>
    draw(
      trying === undefined
        ? { state: "waiting", seconds: Math.ceil(left / SECOND) }
        : { state: "trying" },
    );
  /** Now if the last change is long enough ago, else at the next beat. */
  const soon = (): void => {
    if (clock.now() - drawn >= REDRAW_MS) countdown();
  };
  const schedule = (): void => {
    cancel?.();
    seen = clock.now();
    cancel = clock.after(SECOND, beat);
  };
  const end = (state: ReconnectState | undefined): void => {
    cancel?.();
    trying?.controller.abort();
    trying = undefined;
    active = false;
    draw(state);
  };
  const attempt = (): void => {
    const mine = { controller: new AbortController(), age: 0 };
    trying = mine;
    const work = open(mine.controller.signal).then(
      () => {
        if (trying !== mine) return undefined;
        trying = undefined; // before the end, which gives up a try under way
        returned = clock.now();
        end(undefined);
        if (!unsteady) say(BACK);
        else
          cancel = clock.after(HOLD_MS, () => {
            unsteady = false;
            say(BACK);
          });
        return undefined;
      },
      (error: unknown) => {
        if (trying === mine) failed(error);
      },
    );
    underWay.add(work);
    void work.finally(() => underWay.delete(work));
  };
  const anew = (): void => {
    trying?.controller.abort();
    failures = 0;
    spent = 0;
    refused = undefined;
    attempt();
    soon();
    schedule();
  };
  const pause = (): number => SECOND * (PAUSES[Math.min(failures, PAUSES.length) - 1] ?? 0);
  /** Counts the time since the last look, `atLeast` that much; true when the machine slept meanwhile. */
  const slept = (atLeast: number): boolean => {
    const now = clock.now();
    // A clock set back tells nothing but that the timer ran.
    const passed = Math.max(now - seen, atLeast);
    seen = now;
    spent += passed;
    if (trying === undefined) left -= passed;
    else trying.age += passed;
    return passed - SECOND > (trying === undefined ? pause() : ANSWER_MS);
  };
  const failed = (error: unknown): void => {
    const jumped = slept(0);
    trying = undefined;
    if (isLasting(error)) return giveUp(error);
    const credential = refusedCredential(error);
    if (credential === undefined) refused = undefined;
    else if (refused?.credential === credential) refused.times++;
    else refused = { credential, times: 1 };
    if (refused !== undefined && refused.times >= REFUSALS)
      return giveUp(
        new Error(`${reason(error)}: the runtime refused the same credential ${REFUSALS} times`),
      );
    if (jumped) return anew();
    pauseAfter(error);
  };
  const pauseAfter = (error: unknown): void => {
    if (spent >= GIVE_UP_MS) return giveUp(error);
    failures++;
    left = pause();
    soon();
    schedule();
  };
  const giveUp = (error: unknown): void => {
    end({ state: "ended" });
    say(
      `[SyPi warning] Could not reconnect: ${reason(error)}. Nothing is sent and what you typed is kept. /reconnect tries again, or restart SyPi.`,
    );
  };
  function beat(): void {
    if (slept(SECOND)) return anew();
    if (trying !== undefined && trying.age >= ANSWER_MS) {
      trying.controller.abort();
      return failed(new Error(`the runtime did not answer in ${ANSWER_MS / SECOND} s`));
    }
    if (trying === undefined && left <= 0) attempt();
    else countdown();
    schedule();
  }
  /** The connection was lost again before it had held: one more failed try, not a new series. */
  const goOn = (held: number): void => {
    active = true;
    if (!unsteady)
      say("[SyPi warning] The connection was lost again right after it was back; reconnecting.");
    unsteady = true;
    spent += Math.max(held, 0);
    refused = undefined;
    drawn = Number.NEGATIVE_INFINITY;
    pauseAfter(new Error("the connection was lost each time soon after it was back"));
  };
  const start = (text: string): void => {
    active = true;
    unsteady = false;
    draw({ state: "trying" });
    say(text);
    anew();
  };
  return {
    begin() {
      if (active || stopped) return;
      const held = clock.now() - returned;
      returned = Number.NEGATIVE_INFINITY;
      if (held < HOLD_MS) goOn(held);
      else start("[SyPi warning] Lost the connection to the runtime; reconnecting.");
    },
    tryNow() {
      if (stopped) return;
      if (!active) start("[SyPi] Trying to reconnect to the runtime.");
      else if (trying === undefined || trying.age >= FRESH_MS) anew();
    },
    async stop() {
      stopped = true;
      cancel?.();
      active = false;
      trying?.controller.abort();
      trying = undefined;
      await Promise.all(underWay);
    },
  };
}
