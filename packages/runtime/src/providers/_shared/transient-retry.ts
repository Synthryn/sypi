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

/** Longest silences of a model's stream, in milliseconds; 0 waits for ever. */
export interface StreamStallPolicy {
  readonly firstEventMs: number;
  readonly idleMs: number;
}

/** A silent reply is cancelled after two minutes; keep-alive comments from a busy host count as sound. */
export const DEFAULT_STREAM_STALL: StreamStallPolicy = Object.freeze({
  firstEventMs: 0,
  idleMs: 120_000,
});

/** The provider a request goes to: its transport, and the names a stall error gives. */
export interface RetryTarget {
  readonly fetcher: typeof fetch;
  readonly providerId?: string;
  readonly selection: { readonly model: string };
}

export interface RetryGuards {
  readonly stall: () => StreamStallPolicy;
  /** A body above this many bytes is not sent again after a connection reset; 0 means no limit. */
  readonly oversizeBytes: number;
  /** Told when a reply that had started goes silent, so the failure can name the cause. */
  readonly onStall?: (error: StreamStallError) => void;
}

/** A stream that went silent; a stall mid-reply surfaces as this error and is never sent again. */
export class StreamStallError extends Error {
  readonly started: boolean;
  constructor(started: boolean, seconds: number, label: RetryTarget) {
    const who = `Provider \`${label.providerId ?? "unnamed"}\` model \`${label.selection.model}\``;
    super(
      started
        ? `${who} stopped replying for ${seconds} seconds; the reply was cancelled and the request was not sent again (providers.streamIdleTimeoutSeconds).`
        : `${who} sent no reply within ${seconds} seconds; the request was cancelled before its first event and no retries are left (providers.streamFirstEventTimeoutSeconds).`,
    );
    this.name = "StreamStallError";
    this.started = started;
  }
}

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
function transientCode(error: unknown): string | undefined {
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

const bodyBytes = (body: RequestInit["body"]): number =>
  typeof body === "string"
    ? Buffer.byteLength(body)
    : body instanceof Uint8Array || body instanceof ArrayBuffer
      ? body.byteLength
      : 0;

/** Marks a rate limit without a stated wait that holds only its own request: it is sent again here. */
export const OWN_LIMIT_HEADER = "x-sypi-own-limit";

/** Marks a reply whose request is already written to the provider: only the idle wait applies to it. */
export const REQUEST_SENT_HEADER = "x-sypi-request-sent";

/**
 * Hands back `reply` once its first chunk has arrived, with the first chunk put back; a stall
 * before it (the caller's timer aborts `cancel`) rejects. Later silences longer than `idleMs`
 * end the stream with a stall error instead; so does the first one when `sent`.
 */
async function watchStream(
  body: ReadableStream<Uint8Array>,
  headers: ResponseInit,
  idleMs: number,
  cancel: AbortSignal,
  label: RetryTarget,
  onStall: ((error: StreamStallError) => void) | undefined,
  sent: boolean,
): Promise<Response> {
  const reader = body.getReader();
  let first: Awaited<ReturnType<typeof reader.read>> | undefined;
  const idle = async (): Promise<NonNullable<typeof first>> => {
    if (idleMs === 0) return reader.read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const stall = new StreamStallError(true, idleMs / 1000, label);
        onStall?.(stall);
        // Reject first: cancelling ends the pending read as a normal close.
        reject(stall);
        reader.cancel(stall).catch(() => undefined);
      }, idleMs);
    });
    try {
      return await Promise.race([reader.read(), silent]);
    } finally {
      clearTimeout(timer);
    }
  };
  const stopped = new Promise<never>((_, reject) => {
    const stop = () => reject(cancel.reason);
    if (cancel.aborted) stop();
    else cancel.addEventListener("abort", stop, { once: true });
  });
  stopped.catch(() => undefined);
  try {
    first = sent ? await idle() : await Promise.race([reader.read(), stopped]);
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    throw error;
  }
  const watched = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = first ?? (await idle());
        first = undefined;
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(watched, headers);
}

/**
 * Sends again a request that failed before the provider said anything of substance: a connection
 * reset, a server error or overload, or a rate limit that states a short wait. Once a reply is
 * handed back, nothing is retried, so no streamed text or tool effect is ever replayed. A wait the
 * provider states beyond `maxDelayMs`, and a rate limit with none, are left to the subscription pause.
 */
export function retryingFetch(
  target: RetryTarget,
  policy: () => TransientRetryPolicy,
  guards: RetryGuards,
  clock: RetryClock = SYSTEM_CLOCK,
): typeof fetch {
  const send = target.fetcher;
  return async (input, init) => {
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? undefined;
    const { maxAttempts, baseDelayMs, maxDelayMs } = policy();
    const stall = guards.stall();
    const again = maxAttempts > 0 && replayable(input, init);
    // A reset on a body this large is likelier the size than the network; statuses are never refused.
    const oversize = guards.oversizeBytes > 0 && bodyBytes(init?.body) > guards.oversizeBytes;
    for (let attempt = 0; ; attempt++) {
      let wait: number | undefined;
      let reply: Response | undefined;
      const cancel = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // Until the reply starts, the first-event wait covers the connection and the headers too.
        if (stall.firstEventMs > 0)
          timer = setTimeout(
            () => cancel.abort(new StreamStallError(false, stall.firstEventMs / 1000, target)),
            stall.firstEventMs,
          );
        const watched = stall.firstEventMs > 0 || stall.idleMs > 0;
        reply = await send(
          input,
          watched
            ? { ...init, signal: signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal }
            : init,
        );
        // A written request leaves the first-event wait: the idle wait judges what follows.
        if (reply.headers.has(REQUEST_SENT_HEADER)) clearTimeout(timer);
        if (watched && reply.body !== null)
          reply = await watchStream(
            reply.body,
            reply,
            stall.idleMs,
            cancel.signal,
            target,
            guards.onStall,
            reply.headers.has(REQUEST_SENT_HEADER),
          );
      } catch (error) {
        const stalled = cancel.signal.reason instanceof StreamStallError && !signal?.aborted;
        if (!stalled && (signal?.aborted || !transientCode(error))) throw error;
        if (!again || (oversize && !stalled) || attempt >= maxAttempts)
          throw stalled ? cancel.signal.reason : error;
        reply = undefined;
      } finally {
        clearTimeout(timer);
      }
      if (reply !== undefined) {
        const stated = retryAfterMs(reply.headers, clock.now());
        const transient =
          RETRY_STATUSES.has(reply.status) ||
          (reply.status === 429 && (stated !== undefined || reply.headers.has(OWN_LIMIT_HEADER)));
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
