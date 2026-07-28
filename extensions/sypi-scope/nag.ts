/**
 * jardopi-scope/nag — the politeness layer for the scope flag: a night
 * "don't-nag" window and a per-key rate limiter.
 */
import type { NightWindow } from "./config.ts";

/** Is `now` inside the quiet window? Local-hour based, may wrap past midnight
 * (`start` > `end`, e.g. 22→7); `false` disables the concept entirely. */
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
 * distinct key (e.g. a different out-of-scope file) is independent.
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
}
