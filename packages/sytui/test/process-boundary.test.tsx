/** @jsxImportSource @sytui/jsx */

import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  isSytuiError,
  runSytuiApp,
  staticSource,
  type SytuiJobControlHooks,
  type SytuiJobControlSignal,
  type SytuiOwnedProcessHooks,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import type { StdioInputStream, StdioOutputStream } from "@sytui/host-node";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly columns = 40;
  readonly isTTY = true;
  readonly rows = 12;
  readonly rawCalls: boolean[] = [];
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    this.rawCalls.push(enabled);
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  readonly columns = 40;
  readonly isTTY = true;
  readonly rows = 12;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

class ProcessBoundary implements SytuiOwnedProcessHooks {
  readonly supportedSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  readonly raised: SytuiProcessSignal[] = [];
  readonly rethrown: unknown[] = [];
  readonly #signals = new Map<SytuiProcessSignal, Set<() => void>>();
  readonly #failures = new Map<SytuiProcessFailureEvent, Set<(cause: unknown) => void>>();

  on(signal: SytuiProcessSignal, listener: () => void): this {
    const listeners = this.#signals.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#signals.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiProcessSignal, listener: () => void): this {
    this.#signals.get(signal)?.delete(listener);
    return this;
  }

  raise(signal: SytuiProcessSignal): void {
    this.raised.push(signal);
  }

  onFailure(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    const listeners = this.#failures.get(event) ?? new Set<(cause: unknown) => void>();
    listeners.add(listener);
    this.#failures.set(event, listeners);
    return this;
  }

  removeFailureListener(event: SytuiProcessFailureEvent, listener: (cause: unknown) => void): this {
    this.#failures.get(event)?.delete(listener);
    return this;
  }

  rethrow(cause: unknown): void {
    this.rethrown.push(cause);
  }

  emit(signal: SytuiProcessSignal): void {
    for (const listener of this.#signals.get(signal) ?? []) listener();
  }

  emitFailure(event: SytuiProcessFailureEvent, cause: unknown): void {
    for (const listener of this.#failures.get(event) ?? []) listener(cause);
  }

  listenerCount(signal: SytuiProcessSignal): number {
    return this.#signals.get(signal)?.size ?? 0;
  }

  failureListenerCount(event: SytuiProcessFailureEvent): number {
    return this.#failures.get(event)?.size ?? 0;
  }
}

class JobControlBoundary implements SytuiJobControlHooks {
  readonly #signals = new Map<SytuiJobControlSignal, Set<() => void>>();

  on(signal: SytuiJobControlSignal, listener: () => void): this {
    const listeners = this.#signals.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#signals.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiJobControlSignal, listener: () => void): this {
    this.#signals.get(signal)?.delete(listener);
    return this;
  }

  emit(signal: SytuiJobControlSignal): void {
    for (const listener of this.#signals.get(signal) ?? []) listener();
  }

  listenerCount(signal: SytuiJobControlSignal): number {
    return this.#signals.get(signal)?.size ?? 0;
  }
}

function options(
  input: TestInput,
  output: TestOutput,
  process: SytuiProcessHooks,
  jobControlSource?: JobControlBoundary,
) {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      interrupts: {
        jobControlSource,
        process,
      },
      output,
    },
    source: staticSource(<text>signal boundary</text>),
  };
}

type OwnedCapability = "raise" | "onFailure" | "removeFailureListener" | "rethrow";

function incompleteProcessBoundary(capability: OwnedCapability): ProcessBoundary {
  const process = new ProcessBoundary();
  Object.defineProperty(process, capability, { configurable: true, value: undefined });
  return process;
}

async function waitForInput(input: TestInput): Promise<void> {
  await vi.waitFor(() => expect(input.listenerCount("data")).toBe(1), { timeout: 500 });
}

describe("sytui process boundary", () => {
  it("restores before re-raising a supported fatal signal", async () => {
    const input = new TestInput();
    const process = new ProcessBoundary();
    const running = runSytuiApp(options(input, new TestOutput(), process));

    await waitForInput(input);
    expect(process.listenerCount("SIGHUP")).toBe(1);
    process.emit("SIGHUP");

    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "SIGHUP",
      close: { outcome: "closed" },
    });
    expect(input.rawCalls).toEqual([true, false]);
    expect(process.raised).toEqual(["SIGHUP"]);
    expect(process.listenerCount("SIGHUP")).toBe(0);
  });

  it("escalates a later process signal while asynchronous cleanup is pending", async () => {
    const input = new TestInput();
    const process = new ProcessBoundary();
    const running = runSytuiApp(options(input, new TestOutput(), process));

    await waitForInput(input);
    process.emit("SIGINT");
    process.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "SIGTERM",
      close: { outcome: "closed" },
    });
    expect(process.raised).toEqual(["SIGTERM"]);
  });

  it("uses one owned process boundary for setup, cleanup, and fatal propagation", async () => {
    const input = new TestInput();
    const first = new ProcessBoundary();
    const second = new ProcessBoundary();
    const configured = options(input, new TestOutput(), first);
    let processReads = 0;
    const processBoundaries = [first, second];
    const rotating = { ...configured.advanced.interrupts };
    Object.defineProperty(rotating, "process", {
      configurable: true,
      get: () => {
        processReads += 1;
        return processBoundaries[processReads - 1];
      },
    });
    const running = runSytuiApp({
      ...configured,
      advanced: { ...configured.advanced, interrupts: rotating },
    });

    await waitForInput(input);
    expect(processReads).toBe(1);
    expect(first.listenerCount("SIGTERM")).toBe(1);
    expect(second.listenerCount("SIGTERM")).toBe(0);
    first.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({ signal: "SIGTERM" });
    expect(first.listenerCount("SIGTERM")).toBe(0);
    expect(first.raised).toEqual(["SIGTERM"]);
    expect(second.raised).toEqual([]);
    expect(processReads).toBe(1);
  });

  it("restores before re-raising uncaught process failures", async () => {
    const input = new TestInput();
    const process = new ProcessBoundary();
    const failure = new Error("fatal test failure");
    const running = runSytuiApp(options(input, new TestOutput(), process));

    await waitForInput(input);
    expect(process.failureListenerCount("uncaughtException")).toBe(1);
    process.emitFailure("uncaughtException", failure);

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(process.rethrown).toEqual([failure]);
    expect(process.failureListenerCount("uncaughtException")).toBe(0);
  });

  it("restores before re-raising unhandled rejections", async () => {
    const input = new TestInput();
    const process = new ProcessBoundary();
    const failure = new Error("unhandled test rejection");
    const running = runSytuiApp(options(input, new TestOutput(), process));

    await waitForInput(input);
    expect(process.failureListenerCount("unhandledRejection")).toBe(1);
    process.emitFailure("unhandledRejection", failure);

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(process.rethrown).toEqual([failure]);
    expect(process.failureListenerCount("unhandledRejection")).toBe(0);
  });

  for (const capability of ["raise", "onFailure", "removeFailureListener", "rethrow"] as const) {
    it(`rejects an owned boundary without ${capability}`, async () => {
      const input = new TestInput();
      const process = incompleteProcessBoundary(capability);

      const failure = await runSytuiApp(options(input, new TestOutput(), process)).then(
        () => null,
        (cause: unknown) => cause,
      );
      expect(isSytuiError(failure)).toBe(true);
      expect(failure).toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
      expect(input.rawCalls).toEqual([]);
      expect(process.listenerCount("SIGINT")).toBe(0);
      expect(process.listenerCount("SIGHUP")).toBe(0);
    });
  }

  it("leaves an incomplete boundary to a caller-owned runner", async () => {
    const input = new TestInput();
    const process = incompleteProcessBoundary("rethrow");
    const configured = options(input, new TestOutput(), process);
    const running = runSytuiApp({
      ...configured,
      advanced: {
        ...configured.advanced,
        interrupts: { process, signalPolicy: "caller" },
      },
    });

    await waitForInput(input);
    expect(process.listenerCount("SIGINT")).toBe(0);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("uses the explicitly typed job-control boundary", async () => {
    const input = new TestInput();
    const process = new ProcessBoundary();
    const jobControl = new JobControlBoundary();
    const running = runSytuiApp(options(input, new TestOutput(), process, jobControl));

    await waitForInput(input);
    expect(process.listenerCount("SIGINT")).toBe(1);
    expect(jobControl.listenerCount("SIGTSTP")).toBe(1);
    expect(jobControl.listenerCount("SIGCONT")).toBe(1);
    jobControl.emit("SIGTSTP");
    jobControl.emit("SIGCONT");
    await new Promise<void>((resolve) => setImmediate(resolve));
    process.emit("SIGINT");

    await expect(running).resolves.toMatchObject({ signal: "SIGINT", outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false, true, false]);
    expect(jobControl.listenerCount("SIGTSTP")).toBe(0);
    expect(jobControl.listenerCount("SIGCONT")).toBe(0);
  });
});
