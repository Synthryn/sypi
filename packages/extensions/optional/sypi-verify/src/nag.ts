/**
 * sypi-verify/nag: the shared politeness layer: a night "don't-nag" window
 * and a per-key rate limiter. Every ask/nudge/gate injection routes through
 * these so verification never spams the model or nags at 3am.
 */
import type { NightWindow } from "./config.ts";

/**
 * Is `now` inside the quiet window? The window is local-hour based and may wrap
 * past midnight (`start` > `end`, e.g. 22→7). A zero-width window (start == end)
 * is never night. `false` disables the concept entirely.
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
 * distinct key (e.g. a new failure fingerprint) is independent.
 */
export class RateLimiter {
  private readonly last = new Map<string, number>();
  private readonly windowMs: number;

  constructor(windowMs: number) {
    this.windowMs = windowMs;
  }

  allow(key: string, now: number): boolean {
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < this.windowMs) return false;
    this.last.set(key, now);
    return true;
  }

  /** Forget a key so its next `allow` fires immediately (e.g. after the failure clears). */
  reset(key: string): void {
    this.last.delete(key);
  }
}
