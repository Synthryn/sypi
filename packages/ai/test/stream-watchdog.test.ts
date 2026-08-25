import { describe, expect, it, vi } from "vitest";
import { type StreamWatchdogTimers, watchAsyncIterable } from "../src/utils/stream-watchdog.ts";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolver: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolver = resolve;
  });
  return {
    promise,
    resolve: (value) => {
      resolver?.(value);
    },
  };
}

function manualTimers(): {
  timers: StreamWatchdogTimers;
  fire: () => void;
  clear: ReturnType<typeof vi.fn>;
} {
  let callback: (() => void) | undefined;
  const clear = vi.fn<(handle: unknown) => void>(() => {
    callback = undefined;
  });
  return {
    timers: {
      setTimeout: (next) => {
        callback = next;
        return "idle";
      },
      clearTimeout: clear,
    },
    fire: () => callback?.(),
    clear,
  };
}

describe("watchAsyncIterable", () => {
  it("classifies an injected idle timeout and tears down the source", async () => {
    const gate = deferred<void>();
    let returned = false;
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => gate.promise.then(() => ({ value: "late", done: false as const })),
          return: async () => {
            returned = true;
            return { value: undefined, done: true as const };
          },
        };
      },
    };
    const manual = manualTimers();
    const watched = watchAsyncIterable(source, {
      idleTimeoutMs: 10,
      timers: manual.timers,
    });
    const next = watched[Symbol.asyncIterator]().next();
    await Promise.resolve();

    manual.fire();
    await expect(next).rejects.toMatchObject({ reason: "idle" });
    expect(returned).toBe(true);
    expect(manual.clear).toHaveBeenCalled();
  });

  it("reports caller abort separately from provider failure", async () => {
    const gate = deferred<void>();
    const controller = new AbortController();
    const source: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: () => gate.promise.then(() => ({ value: "late", done: false as const })),
          return: async () => ({ value: undefined, done: true as const }),
        };
      },
    };
    const watched = watchAsyncIterable(source, { signal: controller.signal });
    const next = watched[Symbol.asyncIterator]().next();

    controller.abort("caller stopped");
    await expect(next).rejects.toMatchObject({ reason: "aborted" });
  });

  it("preserves provider failures and consumer errors", async () => {
    const providerFailure: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return { next: async () => Promise.reject(new Error("provider failed")) };
      },
    };
    await expect(
      watchAsyncIterable(providerFailure)[Symbol.asyncIterator]().next(),
    ).rejects.toThrow("provider failed");

    const consumerSource: AsyncIterable<string> = {
      [Symbol.asyncIterator]() {
        return {
          next: async () => ({ value: "chunk", done: false as const }),
          return: async () => ({ value: undefined, done: true as const }),
        };
      },
    };
    const iterator = watchAsyncIterable(consumerSource)[Symbol.asyncIterator]();
    await iterator.next();
    await expect(iterator.throw?.(new Error("consumer failed"))).rejects.toThrow("consumer failed");
  });
});
