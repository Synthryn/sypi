/**
 * Is `now` inside the quiet window? The window is local-hour based and may wrap
 * past midnight (`start` > `end`, e.g. 22→7). A zero-width window (start == end)
 * is never night. `false` disables the concept entirely.
 */
export function isNight(now, window) {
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
  windowMs;
  last = new Map();
  constructor(windowMs) {
    this.windowMs = windowMs;
  }
  allow(key, now) {
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < this.windowMs) return false;
    this.last.set(key, now);
    return true;
  }
  /** Forget a key so its next `allow` fires immediately (e.g. after the failure clears). */
  reset(key) {
    this.last.delete(key);
  }
}
