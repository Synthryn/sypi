import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { Text } from "@sytui/ui";

import {
  createApp,
  createAppSource,
  runApp,
  type SytuiAdvancedAppOptions,
  type SytuiAppOptions,
  type SytuiJobControlHooks,
  type SytuiProcessFailureEvent,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import type { StdioInputStream, StdioOutputStream } from "@sytui/host-node";

type TestProcessSignal = SytuiProcessSignal | "SIGCONT" | "SIGTSTP";

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  rows = 20;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class TestProcessHooks implements SytuiProcessHooks, SytuiJobControlHooks {
  readonly #listeners = new Map<TestProcessSignal, Set<() => void>>();

  on(signal: TestProcessSignal, listener: () => void): this {
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: TestProcessSignal, listener: () => void): this {
    this.#listeners.get(signal)?.delete(listener);
    return this;
  }

  raise(_signal: SytuiProcessSignal): void {}

  onFailure(_event: SytuiProcessFailureEvent, _listener: (cause: unknown) => void): this {
    return this;
  }

  removeFailureListener(
    _event: SytuiProcessFailureEvent,
    _listener: (cause: unknown) => void,
  ): this {
    return this;
  }

  rethrow(_cause: unknown): void {}

  emit(signal: TestProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: TestProcessSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  interrupts: SytuiAdvancedAppOptions["interrupts"],
): SytuiAppOptions<null> {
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
      interrupts,
      output,
    },
    source: createAppSource({
      initialState: null,
      render: () => Text({ text: "job-control" }),
    }),
  };
}

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

describe("sytui job-control lifecycle", () => {
  it("restores modes and repaints after a continue in runApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runApp(
      appOptions(input, output, { jobControlSource: processHooks, process: processHooks }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(1);
    expect(processHooks.listenerCount("SIGCONT")).toBe(1);
    const initialBytes = output.bytes.length;
    processHooks.emit("SIGCONT");
    processHooks.emit("SIGTSTP");
    processHooks.emit("SIGTSTP");
    expect(input.rawCalls).toEqual([true, false]);
    processHooks.emit("SIGCONT");
    processHooks.emit("SIGCONT");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(input.rawCalls).toEqual([true, false, true]);
    expect(output.bytes.length).toBeGreaterThan(initialBytes);

    processHooks.emit("SIGTERM");
    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    expect(processHooks.listenerCount("SIGCONT")).toBe(0);
    expect(input.rawCalls).toEqual([true, false, true, false]);
  });

  it("supports caller-managed job-control boundaries through createApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const app = createApp(
      appOptions(input, output, {
        jobControl: true,
        jobControlSource: processHooks,
        process: processHooks,
      }),
    );

    await app.start();
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(1);
    expect(processHooks.listenerCount("SIGCONT")).toBe(1);
    processHooks.emit("SIGTSTP");
    processHooks.emit("SIGCONT");
    await app.whenIdle();
    expect(input.rawCalls).toEqual([true, false, true]);

    await app.close();
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    expect(processHooks.listenerCount("SIGCONT")).toBe(0);
    expect(input.rawCalls).toEqual([true, false, true, false]);
  });
});
