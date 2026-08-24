/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  createApp,
  runApp,
  staticSource,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";

class TestInput extends EventEmitter {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter {
  readonly columns = 20;
  readonly isTTY = true;
  readonly rows = 4;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly #failureListeners = new Map<SytuiProcessFailureEvent, Set<(cause: unknown) => void>>();

  on(signal: SytuiProcessSignal, listener: () => void): this {
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiProcessSignal, listener: () => void): this {
    this.#listeners.get(signal)?.delete(listener);
    return this;
  }

  raise(_signal: SytuiProcessSignal): void {}

  onFailure(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    const listeners = this.#failureListeners.get(event) ?? new Set<(cause: unknown) => void>();
    listeners.add(listener);
    this.#failureListeners.set(event, listeners);
    return this;
  }

  removeFailureListener(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    this.#failureListeners.get(event)?.delete(listener);
    return this;
  }

  rethrow(_cause: unknown): void {}

  emit(signal: SytuiProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: SytuiProcessSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

async function withTimeout<Value>(operation: Promise<Value>): Promise<Value> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => timeout.reject(new Error("run did not settle")), 100);
  try {
    return await Promise.race([operation, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

describe("sytui run lifecycle cancellation", () => {
  it("closes runApp when an async key handler never settles", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const handlerStarted = Promise.withResolvers<void>();
    const never = new Promise<boolean>(() => undefined);
    const running = runApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        interrupts: { process: processHooks },
        output: new TestOutput(),
      },
      interactionOptions: {
        onKeyAsync: () => {
          handlerStarted.resolve();
          processHooks.emit("SIGTERM");
          return never;
        },
      },
      source: staticSource(<text>ready</text>),
    });

    await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1), { timeout: 100 });
    input.emit("data", Uint8Array.from([0x0d]));
    await handlerStarted.promise;

    await expect(withTimeout(running)).resolves.toMatchObject({
      outcome: "terminated",
      signal: "SIGTERM",
      close: { outcome: "closed" },
    });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("returns a typed termination receipt for a terminate interaction", async () => {
    const input = new TestInput();
    const processHooks = new TestProcessHooks();
    const app = createApp({
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input,
        interrupts: { process: processHooks },
        output: new TestOutput(),
      },
      source: staticSource(<text>ready</text>),
    });

    const running = app.run();
    await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1), { timeout: 100 });
    const dispatch = app.interaction.dispatch({
      routeGeneration: "1",
      signal: "terminate",
      type: "signal",
    });
    expect(dispatch).toMatchObject({ ok: true });
    await expect(withTimeout(running)).resolves.toMatchObject({
      outcome: "terminated",
      signal: "terminate",
      close: { outcome: "closed" },
    });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });
});
