import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Anthropic prompt-cache keepalive (beta `cache-keepalive-2026-09-03`). A subscription request on the
 * 1-hour cache advertises the beta; when the reply says `anthropic-cache-keepalive: active` the server
 * holds a record for that request, and `POST /v1/messages/cache_touch {request_id}` renews it. We touch
 * about every 30 seconds, but only while the session is open and has been active recently, so an idle or
 * closed window sends nothing. A refused touch (400/403) or three failures in a row switch it off for a
 * cool-down; a failed touch is never retried sooner than the next interval.
 */
// As Claude Code sends it; per OMP anthropic-cache-keepalive.ts (not in published Anthropic docs).
export const CACHE_KEEPALIVE_BETA = "cache-keepalive-2026-09-03";
export const CACHE_KEEPALIVE_HEADER = "anthropic-cache-keepalive";
export const CACHE_TOUCH_ENDPOINT = "https://api.anthropic.com/v1/messages/cache_touch";

export const TOUCH_INTERVAL_MS = 30_000;
/** Touches stop this long after the session's last request. */
export const ACTIVITY_WINDOW_MS = 10 * 60_000;
export const FAILURE_LIMIT = 3;
export const COOLDOWN_MS = 60 * 60_000;

export interface KeepaliveClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const realClock: KeepaliveClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** Renews one record and returns the HTTP status; a network failure throws. */
export type Touch = (requestId: string) => Promise<number>;

export class CacheKeepalive {
  readonly #clock: KeepaliveClock;
  readonly #isOpen: () => boolean;
  #timer: unknown;
  #touch: Touch | undefined;
  #requestId: string | undefined;
  #lastActive = 0;
  #failures = 0;
  #offUntil = 0;

  constructor(isOpen: () => boolean, clock: KeepaliveClock = realClock) {
    this.#isOpen = isOpen;
    this.#clock = clock;
  }

  /** Whether a request may advertise the beta now (not in a cool-down). */
  available(): boolean {
    return this.#clock.now() >= this.#offUntil;
  }

  /** True while a record is being renewed; the paid re-send ping stands down meanwhile. */
  held(): boolean {
    return this.#requestId !== undefined;
  }

  /** A request started or finished: touches may continue for another activity window. */
  note(): void {
    this.#lastActive = this.#clock.now();
  }

  /** The reply for `requestId` holds a record: renew it, replacing the session's previous one. */
  arm(requestId: string, touch: Touch): void {
    this.note();
    this.#touch = touch;
    this.#requestId = requestId;
    this.#schedule();
  }

  stop(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#requestId = undefined;
  }

  #schedule(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = this.#clock.setTimeout(() => void this.#tick(), TOUCH_INTERVAL_MS);
  }

  #cooldown(): void {
    this.#offUntil = this.#clock.now() + COOLDOWN_MS;
    this.#failures = 0;
    this.stop();
  }

  async #tick(): Promise<void> {
    this.#timer = undefined;
    const requestId = this.#requestId;
    if (requestId === undefined || this.#touch === undefined) return;
    if (!this.#isOpen() || this.#clock.now() - this.#lastActive > ACTIVITY_WINDOW_MS)
      return this.stop();
    let status = 0;
    try {
      status = await this.#touch(requestId);
    } catch {
      // A network failure counts like any other failed touch.
    }
    // A newer request replaced the record, or the session stopped, while this touch was in flight.
    if (this.#requestId !== requestId) return;
    if (status === 400 || status === 403) return this.#cooldown();
    if (status >= 200 && status < 300) this.#failures = 0;
    else if (++this.#failures >= FAILURE_LIMIT) return this.#cooldown();
    this.#schedule();
  }
}

const keepalives = new Map<string, CacheKeepalive>();

/** The keepalive of the request being sent, set around a turn's provider calls. */
export const keepaliveScope = new AsyncLocalStorage<CacheKeepalive>();

export function keepaliveHeld(sessionId: string): boolean {
  return keepalives.get(sessionId)?.held() ?? false;
}

export function closeKeepalive(sessionId: string): void {
  keepalives.get(sessionId)?.stop();
  keepalives.delete(sessionId);
}

export function closeAllKeepalives(): void {
  for (const id of keepalives.keys()) closeKeepalive(id);
}

/** Only the 1-hour cache is worth keeping alive. */
const longCache = (body: unknown): boolean =>
  typeof body === "string" && body.includes('"ttl":"1h"');

/**
 * Called by the subscription transport for each outgoing Messages request. Adds the beta to an eligible
 * one (a long-cache request while a keepalive is in scope and not cooling down) and says whether it did;
 * a touch carries the beta itself.
 */
export function keepaliveRequest(headers: Headers, body: unknown, touch: boolean): boolean {
  const advertise = touch || (keepaliveScope.getStore()?.available() === true && longCache(body));
  if (advertise)
    headers.set(
      "anthropic-beta",
      [headers.get("anthropic-beta"), CACHE_KEEPALIVE_BETA].filter(Boolean).join(","),
    );
  return advertise && !touch;
}

/** Called with the reply of a request that advertised the beta: arms renewal when the server holds a record. */
export function keepaliveObserve(headers: Headers, send: typeof fetch): void {
  const requestId = headers.get("request-id");
  if (requestId === null || headers.get(CACHE_KEEPALIVE_HEADER) !== "active") return;
  keepaliveScope.getStore()?.arm(requestId, async (id) => {
    const reply = await send(CACHE_TOUCH_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ request_id: id }),
      signal: AbortSignal.timeout(10_000),
    });
    await reply.body?.cancel();
    return reply.status;
  });
}

/** The session's keepalive, made on first use. */
export function keepaliveFor(
  sessionId: string,
  isOpen: () => boolean,
  clock?: KeepaliveClock,
): CacheKeepalive {
  let held = keepalives.get(sessionId);
  if (!held) keepalives.set(sessionId, (held = new CacheKeepalive(isOpen, clock)));
  return held;
}
