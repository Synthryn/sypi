import { AsyncLocalStorage } from "node:async_hooks";
import { socketSession } from "../_dialects/responses-socket.ts";
import {
  closeKeepalive,
  keepaliveFor,
  keepaliveHeld,
  keepaliveScope,
  type KeepaliveClock,
} from "./cache-keepalive.ts";
import type { CacheWarming } from "../../../../protocol/src/model-controls.ts";

/**
 * Keeps one session's Anthropic prompt cache alive while it is idle. Shortly before the entry the
 * last request wrote would expire, that request is re-sent unchanged and its reply is cut off after
 * `message_start`, which already reports whether the prompt was read from the cache. The ping never
 * runs while a turn is active, and warming ends when the idle cap passes, the cache was missed, the
 * ping failed, or (strategy auto) the prompt grew past the stop threshold.
 */
export interface WarmClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realClock: WarmClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** The request the provider was last sent, exactly as sent (tuning and cache markers applied). */
export interface WarmRequest {
  readonly fetcher: typeof fetch;
  readonly input: string | URL | Request;
  readonly init: RequestInit & { readonly body: string };
  /** How long the entry this request wrote lives: 5 minutes (short) or 1 hour (long). */
  readonly ttlMs: number;
  /** The window the model runs with, for the auto stop threshold. */
  readonly window: number;
}

/** Set around a turn's provider calls: each Anthropic request sent inside it is handed to the sink. */
export const warmSink = new AsyncLocalStorage<(request: WarmRequest) => void>();

export type WarmStop = "idle-cap" | "missed" | "failed" | "large-prompt" | "off" | "closed";

export interface WarmEvents {
  /** A ping is about to be sent. */
  start?(): void;
  /** A ping finished; `stopped` is set when it was the last. */
  end?(result: { cachedTokens: number; promptTokens: number; stopped?: WarmStop }): void;
}

/** Re-send at 90% of the lifetime, but never closer than ten seconds to expiry. */
export function warmDelayMs(ttlMs: number): number {
  return Math.max(1, Math.floor(Math.min(ttlMs * 0.9, ttlMs - 10_000)));
}

export class CacheWarmer {
  #settings: CacheWarming;
  #events: WarmEvents;
  #clock: WarmClock;
  #request: WarmRequest | undefined;
  #timer: unknown;
  #turns = 0;
  #idleSince = 0;
  #inflight: AbortController | undefined;
  #stopped: WarmStop | undefined;
  #pings = 0;
  #cached = 0;

  /** True while the cache_touch keepalive holds the session's cache, so no paid ping is needed. */
  readonly #deferred: () => boolean;

  constructor(
    settings: CacheWarming,
    events: WarmEvents = {},
    clock: WarmClock = realClock,
    deferred: () => boolean = () => false,
  ) {
    this.#deferred = deferred;
    this.#settings = settings;
    this.#events = events;
    this.#clock = clock;
  }

  configure(settings: CacheWarming): void {
    this.#settings = settings;
  }

  /** Every request a turn sends replaces the one to replay. */
  record(request: WarmRequest): void {
    this.#request = request;
    this.#stopped = undefined;
  }

  /** Runs a provider call of the current turn, recording the Anthropic request it sends. */
  run<T>(call: () => T): T {
    return warmSink.run((request) => this.record(request), call);
  }

  /** A turn began: no ping may run, and one in flight is dropped. */
  hold(): void {
    this.#turns++;
    this.#cancel();
  }

  /** A turn ended: the idle gap, and the countdown to the next ping, start now. */
  release(): void {
    this.#turns = Math.max(0, this.#turns - 1);
    if (this.#turns > 0) return;
    this.#idleSince = this.#clock.now();
    this.#schedule();
  }

  /** Ends warming for good (setting off or session closed). */
  stop(reason: "off" | "closed"): void {
    this.#stopped = reason;
    this.#request = undefined;
    this.#cancel();
  }

  /** What the pings since the last turn cost, as the note that opens the next one (empty if none). */
  note(): string {
    const pings = this.#pings;
    const cached = this.#cached;
    this.#pings = 0;
    this.#cached = 0;
    return pings === 0
      ? ""
      : `[SyPi note] Cache keep-alive sent ${pings} ping${pings === 1 ? "" : "s"} while idle (${cached} cached tokens read).\n`;
  }

  #cancel(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#inflight?.abort();
    this.#inflight = undefined;
  }

  #schedule(): void {
    if (this.#timer !== undefined) this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
    const request = this.#request;
    if (request === undefined || this.#stopped !== undefined || this.#turns > 0) return;
    const delay = warmDelayMs(request.ttlMs);
    // The ping after the cap would have to land beyond it.
    if (this.#clock.now() + delay - this.#idleSince > this.#settings.maxIdleMinutes * 60_000) {
      this.#stopped = "idle-cap";
      return;
    }
    this.#timer = this.#clock.setTimeout(() => void this.#ping(), delay);
  }

  async #ping(): Promise<void> {
    this.#timer = undefined;
    const request = this.#request;
    if (request === undefined || this.#turns > 0 || this.#stopped !== undefined) return;
    if (this.#deferred()) return this.#schedule();
    const controller = new AbortController();
    this.#inflight = controller;
    this.#events.start?.();
    let stopped: WarmStop | undefined;
    let cachedTokens = 0;
    let promptTokens = 0;
    try {
      const usage = await firstUsage(request, controller);
      if (controller.signal.aborted) return;
      cachedTokens = usage.cache_read_input_tokens ?? 0;
      promptTokens =
        (usage.input_tokens ?? 0) + cachedTokens + (usage.cache_creation_input_tokens ?? 0);
      this.#pings++;
      this.#cached += cachedTokens;
      if (cachedTokens === 0) stopped = "missed";
      else if (
        this.#settings.strategy === "auto" &&
        promptTokens >=
          Math.min(
            Math.floor((request.window * this.#settings.compactPercent) / 100),
            this.#settings.compactTokens,
          )
      )
        stopped = "large-prompt";
    } catch {
      if (controller.signal.aborted) return;
      stopped = "failed";
    }
    this.#inflight = undefined;
    if (stopped) this.#stopped = stopped;
    this.#events.end?.({ cachedTokens, promptTokens, ...(stopped ? { stopped } : {}) });
    this.#schedule();
  }
}

interface Usage {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** Sends the request and returns the usage of its `message_start` event, then drops the stream. */
async function firstUsage(request: WarmRequest, controller: AbortController): Promise<Usage> {
  const reply = await request.fetcher(request.input, {
    ...request.init,
    signal: controller.signal,
  });
  try {
    if (!reply.ok || reply.body === null) throw new Error(`ping refused: ${reply.status}`);
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of reply.body as unknown as AsyncIterable<Uint8Array>) {
      text += decoder.decode(chunk, { stream: true });
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const event = JSON.parse(line.slice(5)) as { type?: string; message?: { usage?: Usage } };
          if (event.type === "message_start") return event.message?.usage ?? {};
          if (event.type === "error") throw new Error("ping failed");
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
    }
    throw new Error("ping ended before message_start");
  } finally {
    void reply.body?.cancel().catch(() => undefined);
  }
}

/** One warmer per session, so the turn path finds it by session id. */
const warmers = new Map<string, CacheWarmer>();

/** The session's warmer, already held for the turn that is starting; none while warming is off (that also stops and drops it). */
export function warmerFor(
  sessionId: string,
  settings: CacheWarming | undefined,
  events?: WarmEvents,
  clock?: WarmClock,
): CacheWarmer | undefined {
  const warmer = warmerOf(sessionId, settings, events, clock);
  warmer?.hold();
  return warmer;
}

function warmerOf(
  sessionId: string,
  settings: CacheWarming | undefined,
  events?: WarmEvents,
  clock?: WarmClock,
): CacheWarmer | undefined {
  const held = warmers.get(sessionId);
  if (settings === undefined) {
    held?.stop("off");
    warmers.delete(sessionId);
    return undefined;
  }
  if (held) {
    held.configure(settings);
    return held;
  }
  const made = new CacheWarmer(settings, events, clock, () => keepaliveHeld(sessionId));
  warmers.set(sessionId, made);
  return made;
}

export function closeWarmer(sessionId: string): void {
  warmers.get(sessionId)?.stop("closed");
  warmers.delete(sessionId);
}

export function closeAllWarmers(): void {
  for (const id of warmers.keys()) closeWarmer(id);
}
/** What the turn path needs of the service to decide whether a session is open and keepalive is on. */
export interface KeepaliveHost {
  readonly closing: boolean;
  readonly clientActivity: ReadonlyMap<string, { readonly sessionId: string | undefined }>;
  readonly requestTuning?: { readonly cacheKeepalive?: true } | undefined;
}

/**
 * Runs one provider call of a turn with the session's keepalive in scope (and the ping warmer's
 * recorder, when warming is on). With the setting off it stops the session's touches instead.
 */
export function keepaliveRun<T>(
  host: KeepaliveHost,
  sessionId: string,
  warmer: { run<R>(call: () => R): R } | undefined,
  call: () => T,
  clock?: KeepaliveClock,
): T {
  const inner = () => socketSession.run(sessionId, () => (warmer ? warmer.run(call) : call()));
  if (host.requestTuning?.cacheKeepalive !== true) {
    closeKeepalive(sessionId);
    return inner();
  }
  const held = keepaliveFor(
    sessionId,
    () => !host.closing && [...host.clientActivity.values()].some((a) => a.sessionId === sessionId),
    clock,
  );
  held.note();
  return keepaliveScope.run(held, inner);
}
