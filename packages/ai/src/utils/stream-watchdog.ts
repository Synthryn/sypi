export type StreamWatchdogReason = "idle" | "eof" | "aborted" | "consumer";

export interface StreamWatchdogTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StreamWatchdogOptions {
  idleTimeoutMs?: number;
  signal?: AbortSignal;
  timers?: StreamWatchdogTimers;
}

export class StreamWatchdogError extends Error {
  readonly reason: StreamWatchdogReason;

  constructor(reason: StreamWatchdogReason, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "StreamWatchdogError";
    this.reason = reason;
  }
}

export function streamEofError(message: string): StreamWatchdogError {
  return new StreamWatchdogError("eof", message);
}

const defaultTimers: StreamWatchdogTimers = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function abortError(signal: AbortSignal): StreamWatchdogError {
  return new StreamWatchdogError("aborted", "Provider stream aborted by caller", signal.reason);
}

export async function* watchAsyncIterable<T>(
  source: AsyncIterable<T>,
  options: StreamWatchdogOptions = {},
): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]();
  const idleTimeoutMs = options.idleTimeoutMs ?? 0;
  const timers = options.timers ?? defaultTimers;
  const idleEnabled = idleTimeoutMs > 0;
  let idleHandle: unknown;
  let completed = false;
  let primaryFailure: unknown;

  let resolveAbort: (() => void) | undefined;
  const abortPromise =
    options.signal === undefined
      ? undefined
      : new Promise<void>((resolve) => {
          resolveAbort = resolve;
        });
  const onAbort = () => resolveAbort?.();

  if (options.signal?.aborted) throw abortError(options.signal);
  options.signal?.addEventListener("abort", onAbort, { once: true });

  const clearIdle = (): void => {
    if (idleHandle !== undefined) {
      timers.clearTimeout(idleHandle);
      idleHandle = undefined;
    }
  };

  try {
    while (true) {
      if (options.signal?.aborted) throw abortError(options.signal);

      let resolveIdle: (() => void) | undefined;
      const idlePromise = idleEnabled
        ? new Promise<void>((resolve) => {
            resolveIdle = resolve;
            idleHandle = timers.setTimeout(resolve, idleTimeoutMs);
          })
        : undefined;
      const nextPromise = iterator.next();
      const outcome = await Promise.race([
        nextPromise.then((value) => ({ kind: "next" as const, value })),
        ...(idlePromise === undefined ? [] : [idlePromise.then(() => ({ kind: "idle" as const }))]),
        ...(abortPromise === undefined
          ? []
          : [abortPromise.then(() => ({ kind: "abort" as const }))]),
      ]);
      clearIdle();
      resolveIdle?.();

      if (outcome.kind === "idle") {
        throw new StreamWatchdogError(
          "idle",
          `Provider stream idle timeout after ${idleTimeoutMs}ms`,
        );
      }
      if (outcome.kind === "abort") {
        if (options.signal === undefined) {
          throw new Error("Stream watchdog abort completed without a signal");
        }
        throw abortError(options.signal);
      }
      if (outcome.value.done) {
        completed = true;
        return;
      }
      yield outcome.value.value;
    }
  } catch (error: unknown) {
    primaryFailure = error;
    throw error;
  } finally {
    clearIdle();
    options.signal?.removeEventListener("abort", onAbort);
    if (!completed && iterator.return !== undefined) {
      const teardown = iterator.return();
      if (primaryFailure === undefined) {
        await teardown;
      } else {
        void teardown.catch(() => undefined);
      }
    }
  }
}
