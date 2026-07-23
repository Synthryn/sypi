/**
 * jardopi-drift/nag — a night quiet window + per-key rate limiter that every
 * nudge/question routes through.
 *
 * L1: an independent copy of the same primitive jardopi-verify carries — an
 * extension may not import another extension, so the ~40 lines live here too.
 */

/** `end` may wrap past midnight (e.g. 22→7). */
export interface NightWindow {
  start: number;
  end: number;
}

/**
 * Local-hour based; the window may wrap past midnight (`start` > `end`). A
 * zero-width window (start == end) is never night. `false` disables entirely.
 */
export function isNight(now: Date, window: NightWindow | false): boolean {
  if (window === false) return false;
  const { start, end } = window;
  if (start === end) return false;
  const hour = now.getHours();
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

/** The hard cap bounding how often the classifier spawns and the detour nudge fires. */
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
