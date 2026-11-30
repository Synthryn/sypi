/** One wake request: at wall-clock time `at` (ms) run `command` of the package with `text`. */
export interface Wake {
  readonly at: number;
  readonly command: string;
  readonly text: string;
}

/** The clock and timer the registry uses; tests drive their own. */
export interface WakeTimers {
  now(): number;
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** A platform timer cannot wait longer than this (2^31 - 1 ms, about 24.8 days). */
const MAX_DELAY_MS = 2_147_483_647;

export const systemTimers: WakeTimers = {
  now: () => Date.now(),
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    handle.unref();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The shared "wake at" registry: any number of packages each ask for one wake, and ONE timer waits
 * for the earliest of them. With nothing registered there is no timer at all; no polling, so an idle
 * client costs nothing. Due wakes are removed before `onDue` runs, so a wake fires once; the package
 * asks for the next one when its command has run.
 */
export class Wakes {
  private readonly wakes = new Map<string, Wake>();
  private timer: unknown;
  private armedAt = 0;

  private readonly timers: WakeTimers;
  private readonly onDue: (key: string, wake: Wake) => void;

  constructor(timers: WakeTimers, onDue: (key: string, wake: Wake) => void) {
    this.timers = timers;
    this.onDue = onDue;
  }

  /** Whether a timer is waiting. */
  get armed(): boolean {
    return this.timer !== undefined;
  }

  entries(): ReadonlyMap<string, Wake> {
    return this.wakes;
  }

  /** Sets (or with `undefined` clears) the wake of `key`. An unchanged wake leaves the timer alone. */
  set(key: string, wake: Wake | undefined): void {
    const known = this.wakes.get(key);
    if (wake === undefined) {
      if (known === undefined) return;
      this.wakes.delete(key);
    } else {
      if (known?.at === wake.at && known.command === wake.command && known.text === wake.text)
        return;
      this.wakes.set(key, wake);
    }
    this.arm();
  }

  dispose(): void {
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.timer = undefined;
    this.wakes.clear();
  }

  private arm(): void {
    const earliest = Math.min(...[...this.wakes.values()].map((wake) => wake.at));
    if (this.wakes.size === 0) {
      if (this.timer !== undefined) this.timers.clear(this.timer);
      this.timer = undefined;
      return;
    }
    // The timer already waits for this time.
    if (this.timer !== undefined && this.armedAt === earliest) return;
    if (this.timer !== undefined) this.timers.clear(this.timer);
    this.armedAt = earliest;
    this.timer = this.timers.set(
      () => this.fire(),
      Math.min(MAX_DELAY_MS, Math.max(0, earliest - this.timers.now())),
    );
  }

  private fire(): void {
    this.timer = undefined;
    const now = this.timers.now();
    const due = [...this.wakes]
      .filter(([, wake]) => wake.at <= now)
      .toSorted((a, b) => a[1].at - b[1].at);
    for (const [key] of due) this.wakes.delete(key);
    // Wait for what is left before running anything: a handler may register the next wake.
    this.arm();
    for (const [key, wake] of due) this.onDue(key, wake);
  }
}
