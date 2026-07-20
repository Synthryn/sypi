/**
 * jardopi-drift/nag — the anti-nag politeness layer: a night "don't-nag" window
 * and a per-key rate limiter. Every nudge/question this extension raises routes
 * through both, so drift-correction never spams the model or nags overnight —
 * the CRITICAL constraint Jarod repeated: an overnight run must NOT be bogged
 * with a hundred questions.
 *
 * L1: an independent copy of the same primitive jardopi-verify carries — an
 * extension may not import another extension, so the ~40 lines live here too.
 */

/** A local-time quiet window; `end` may wrap past midnight (e.g. 22→7). */
export interface NightWindow {
  /** Hour (0-23) the quiet window opens. */
  start: number;
  /** Hour (0-23) the quiet window closes. */
  end: number;
}

/**
 * Is `now` inside the quiet window? Local-hour based; the window may wrap past
 * midnight (`start` > `end`). A zero-width window (start == end) is never night.
 * `false` disables the concept entirely.
 */
export function isNight(now: Date, window: NightWindow | false): boolean {
  if (window === false) return false;
  const { start, end } = window;
  if (start === end) return false;
  const hour = now.getHours();
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/**
 * Fire-once-per-window gate keyed by an arbitrary string. `allow` returns true
 * at most once per `windowMs` for a given key and records the timestamp; a
 * distinct key is independent. This is the hard cap that bounds how often the
 * classifier spawns and how often the detour nudge appears.
 */
export class RateLimiter {
  private readonly last = new Map<string, number>();

  constructor(private readonly windowMs: number) {}

  allow(key: string, now: number): boolean {
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < this.windowMs) return false;
    this.last.set(key, now);
    return true;
  }

  /** Forget a key so its next `allow` fires immediately (e.g. after real progress). */
  reset(key: string): void {
    this.last.delete(key);
  }
}
