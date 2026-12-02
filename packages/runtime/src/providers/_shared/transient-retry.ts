import { retryAfterMs } from "./probe.ts";

/** Retries after the first send; 0 sends once. Delays double from `baseDelayMs` up to `maxDelayMs`. */
export interface TransientRetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
}

export const DEFAULT_TRANSIENT_RETRY: TransientRetryPolicy = Object.freeze({
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 30_000,
});

export interface RetryClock {
  now(): number;
  /** Resolves after `ms`; rejects with the signal's reason when it aborts first. */
  sleep(ms: number, signal: AbortSignal | undefined): Promise<void>;
  random(): number;
}

const SYSTEM_CLOCK: RetryClock = {
  now: () => Date.now(),
  random: () => Math.random(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason);
      const stop = () => {
        clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", stop);
        resolve();
      }, ms);
      signal?.addEventListener("abort", stop, { once: true });
    }),
};

/** Connection failures after which the provider has sent nothing back. */
const RESET_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
  "ECONNABORTED",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
]);
/** Server-side refusals that say "try again": server errors and the overloaded status. */
const RETRY_STATUSES = new Set([500, 502, 503, 504, 529]);

/** The code of the first transient connection failure in an error's cause chain. */
export function transientCode(error: unknown): string | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const { code } = cause as NodeJS.ErrnoException;
    if (typeof code === "string" && RESET_CODES.has(code)) return code;
  }
  return undefined;
}

/** A body that can be sent again as it was; a stream or an already used request cannot. */
const replayable = (input: Parameters<typeof fetch>[0], init: RequestInit | undefined): boolean =>
  !(input instanceof Request) &&
  (init?.body === undefined ||
    init.body === null ||
    typeof init.body === "string" ||
    init.body instanceof Uint8Array ||
    init.body instanceof ArrayBuffer);

/**
 * Sends again a request that failed before the provider said anything of substance: a connection
 * reset, a server error or overload, or a rate limit that states a short wait. Once a reply is
 * handed back, nothing is retried, so no streamed text or tool effect is ever replayed. A wait the
 * provider states beyond `maxDelayMs`, and a rate limit with none, are left to the subscription pause.
 */
export function retryingFetch(
  send: typeof fetch,
  policy: () => TransientRetryPolicy,
  clock: RetryClock = SYSTEM_CLOCK,
): typeof fetch {
  return async (input, init) => {
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? undefined;
    const { maxAttempts, baseDelayMs, maxDelayMs } = policy();
    const again = maxAttempts > 0 && replayable(input, init);
    for (let attempt = 0; ; attempt++) {
      let wait: number | undefined;
      let reply: Response | undefined;
      try {
        reply = await send(input, init);
      } catch (error) {
        if (signal?.aborted || !again || attempt >= maxAttempts || !transientCode(error))
          throw error;
      }
      if (reply !== undefined) {
        const stated = retryAfterMs(reply.headers, clock.now());
        const transient =
          RETRY_STATUSES.has(reply.status) || (reply.status === 429 && stated !== undefined);
        if (!again || attempt >= maxAttempts || !transient) return reply;
        if (stated !== undefined && stated > maxDelayMs) return reply;
        wait = stated;
        await reply.body?.cancel().catch(() => undefined);
      }
      const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      await clock.sleep(wait ?? backoff * (0.5 + clock.random() / 2), signal);
    }
  };
}
