import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import {
  createStdioTerminal,
  createStdioTerminalHandle,
  createStdioWriter,
  type NodeTerminalHandleReadResult,
  type StdioInputStream,
  type StdioOutputStream,
  type StdioProcessSignal,
} from "../src/index.ts";

const OPEN_PLAN = {
  kind: "open-posix-tty",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
  profile: { kind: "posix-tty", revision: "0.1", terminfoProfile: "xterm-256color" },
} as const;

const CLOSE_PLAN = {
  kind: "close-posix-tty-handle",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
} as const;

const PLAIN_OPEN_PLAN = {
  kind: "open-plain",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
  profile: { kind: "plain", revision: "0.1" },
} as const;

const PLAIN_CLOSE_PLAN = {
  kind: "close-plain-handle",
  revision: "0.1",
  routeId: "stdio-route",
  routeGeneration: "1",
} as const;

const MAX_INPUT_CHUNK_BYTES = 65_536;
const MAX_QUEUED_INPUT_BYTES = 4_194_304;

class FakeInput extends EventEmitter implements StdioInputStream {
  columns = 70;
  isTTY = true;
  failPause = false;
  failRawRestore = false;
  failResume = false;
  removeFailures = new Set<string>();
  removeAttempts: string[] = [];
  isRaw = false;
  paused = true;
  pauseCalls = 0;
  resumeCalls = 0;
  rawCalls: boolean[] = [];
  rows = 20;

  pause(): this {
    this.pauseCalls += 1;
    if (this.failPause) throw new Error("pause failed");
    this.paused = true;
    return this;
  }

  resume(): this {
    this.resumeCalls += 1;
    if (this.failResume) throw new Error("resume failed");
    this.paused = false;
    return this;
  }

  isPaused(): boolean {
    return this.paused;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    if (!enabled && this.failRawRestore) throw new Error("raw restore failed");
    this.isRaw = enabled;
    return this;
  }

  override removeListener(event: string, listener: (...arguments_: unknown[]) => void): this {
    this.removeAttempts.push(event);
    if (this.removeFailures.has(event)) throw new Error(`detach ${event} failed`);
    return super.removeListener(event, listener);
  }
}

class FakeOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 100;
  rows = 40;
  blockWrites = false;
  failWrites = false;
  writes: Uint8Array[] = [];

  write(bytes: Uint8Array): boolean {
    if (this.failWrites) throw new Error("mode disable failed");
    this.writes.push(Uint8Array.from(bytes));
    if (this.blockWrites && this.emitDrainDuringWrite) this.emit("drain");
    return !this.blockWrites;
  }

  emitDrainDuringWrite = false;
}

class SynchronousErrorOutput extends EventEmitter implements StdioOutputStream {
  readonly failure = new Error("synchronous stdout failure");

  write(_bytes: Uint8Array): boolean {
    this.emit("error", this.failure);
    return true;
  }
}

class OpeningErrorOutput extends EventEmitter implements StdioOutputStream {
  columns = 100;
  isTTY = true;
  rows = 40;
  writes: Uint8Array[] = [];
  #failed = false;

  write(bytes: Uint8Array): boolean {
    this.writes.push(Uint8Array.from(bytes));
    if (!this.#failed) {
      this.#failed = true;
      this.emit("error", new Error("open output failed"));
    }
    return true;
  }
}

class FakeSignalSource {
  readonly #listeners = new Set<() => void>();
  readonly supportedSignals = ["SIGINT", "SIGHUP", "SIGQUIT"] as const;
  failRemove = false;

  on(_event: StdioProcessSignal, listener: () => void): void {
    this.#listeners.add(listener);
  }

  removeListener(_event: StdioProcessSignal, listener: () => void): void {
    if (this.failRemove) throw new Error("signal detach failed");
    this.#listeners.delete(listener);
  }

  emit(_signal: StdioProcessSignal = "SIGINT"): void {
    for (const listener of this.#listeners) listener();
  }

  get listenerAttached(): boolean {
    return this.#listeners.size > 0;
  }

  listenerCount(): number {
    return this.#listeners.size;
  }
}

class FakeResizeSource {
  columns = 132;
  rows = 44;
  readonly #listeners = new Set<(...arguments_: unknown[]) => void>();

  on(_event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): this {
    this.#listeners.add(listener);
    return this;
  }

  removeListener(_event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): this {
    this.#listeners.delete(listener);
    return this;
  }

  emit(...arguments_: readonly unknown[]): void {
    for (const listener of this.#listeners) listener(...arguments_);
  }

  listenerCount(): number {
    return this.#listeners.size;
  }
}

class FakeJobControlSource {
  readonly #listeners = new Map<string, Set<() => void>>();

  on(event: string, listener: () => void): void {
    const listeners = this.#listeners.get(event) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
  }

  removeListener(event: string, listener: () => void): void {
    this.#listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of this.#listeners.get(event) ?? []) listener();
  }
}

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function concatTestBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function requireInputBytes(result: NodeTerminalHandleReadResult): Uint8Array {
  if (result.outcome !== "input" || typeof result.input === "string") {
    throw new Error("expected a bounded byte input result");
  }
  return result.input;
}

describe("SyTUI stdio terminal boundary", () => {
  it("restores a borrowed paused stdin stream exactly once", () => {
    const input = new FakeInput();
    const handle = createStdioTerminalHandle({
      input,
      inputOwnership: "borrowed",
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.inputOwnership).toBe("borrowed");
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.resumeCalls).toBe(1);
    expect(input.paused).toBe(false);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(1);
    expect(input.paused).toBe(true);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(1);
  });

  it("does not change an already-flowing borrowed stdin stream", () => {
    const input = new FakeInput();
    input.paused = false;
    const handle = createStdioTerminalHandle({
      input,
      inputOwnership: "borrowed",
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.resumeCalls).toBe(0);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.pauseCalls).toBe(0);
    expect(input.paused).toBe(false);
  });

  it("reads injected bytes and resize events, then restores raw mode", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.rawCalls).toEqual([true]);
    expect(input.resumeCalls).toBe(1);

    const source = Uint8Array.from([0x1b, 0x5b, 0x41]);
    const inputRead = handle.read();
    input.emit("data", source);
    const inputResult = await inputRead;
    expect(inputResult).toEqual({ outcome: "input", input: source });

    const resizeRead = handle.read();
    output.columns = 101;
    output.rows = 41;
    output.emit("resize");
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 101, rows: 41 });

    const close = handle.close(CLOSE_PLAN);
    expect(close).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.pauseCalls).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("admits one large stream chunk as bounded, lossless reads", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });
    const source = Uint8Array.from({ length: 65_536 * 4 + 17 }, (_, index) => index % 251);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", source);

    const chunks: Uint8Array[] = [];
    let received = 0;
    while (received < source.byteLength) {
      const result = await handle.read();
      expect(result.outcome).toBe("input");
      const boundedInput = requireInputBytes(result);
      expect(boundedInput.byteLength).toBeLessThanOrEqual(65_536);
      expect(boundedInput.buffer.byteLength).toBe(boundedInput.byteLength);
      chunks.push(boundedInput);
      received += boundedInput.byteLength;
    }

    expect(concatTestBytes(chunks)).toEqual(source);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("rejects oversized byte and string data before admitting a prefix", async () => {
    const sources: readonly (Uint8Array | string)[] = [
      Uint8Array.from({ length: MAX_QUEUED_INPUT_BYTES + 1 }, (_, index) => index % 251),
      "a".repeat(MAX_QUEUED_INPUT_BYTES + 1),
    ];

    for (const source of sources) {
      const input = new FakeInput();
      const output = new FakeOutput();
      const handle = createStdioTerminalHandle({ input, output, rawMode: false });

      expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
      const pendingRead = handle.read();
      input.emit("data", source);
      await expect(pendingRead).resolves.toEqual({
        outcome: "unavailable",
        reason: "stdio input queue capacity exceeded",
      });
      await expect(handle.read()).resolves.toEqual({
        outcome: "unavailable",
        reason: "stdio input queue capacity exceeded",
      });
      expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    }
  });

  it("accounts full queued remainders and preserves a bounded string continuation", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });
    const source = "a".repeat(MAX_INPUT_CHUNK_BYTES * 3 + 17);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    input.emit("data", source);
    const firstChunk = requireInputBytes(await pendingRead);
    const chunks: Uint8Array[] = [firstChunk];
    let received = firstChunk.byteLength;
    while (received < source.length) {
      const chunk = requireInputBytes(await handle.read());
      expect(chunk.byteLength).toBeLessThanOrEqual(MAX_INPUT_CHUNK_BYTES);
      expect(chunk.buffer.byteLength).toBe(chunk.byteLength);
      chunks.push(chunk);
      received += chunk.byteLength;
    }

    expect(concatTestBytes(chunks)).toEqual(textBytes(source));
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("fails closed when separate retained remainders exceed the input queue budget", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("data", "a".repeat(MAX_QUEUED_INPUT_BYTES - MAX_INPUT_CHUNK_BYTES));
    input.emit(
      "data",
      Uint8Array.from({ length: MAX_INPUT_CHUNK_BYTES * 2 }, (_, index) => index % 251),
    );

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio input queue capacity exceeded",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("preserves split input chunks in order across the PTY stream boundary", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const firstRead = handle.read();
    input.emit("data", Uint8Array.of(0x1b));
    await expect(firstRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x1b) });

    const secondRead = handle.read();
    input.emit("data", Uint8Array.of(0x5b));
    await expect(secondRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x5b) });

    const thirdRead = handle.read();
    input.emit("data", Uint8Array.of(0x41));
    await expect(thirdRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x41) });

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("reads resize dimensions from a proxied output without installing a global listener", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown =>
        Reflect.get(value, property, receiver) as unknown,
    });
    const processResizeListeners = process.listenerCount("resize");
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(process.listenerCount("resize")).toBe(processResizeListeners);

    const resizeRead = handle.read();
    target.columns = 120;
    target.rows = 30;
    output.emit("resize");
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 120, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 120, rows: 30 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(process.listenerCount("resize")).toBe(processResizeListeners);
  });

  it("rejects malformed resize dimensions and keeps the last valid viewport", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.columns = 0;
    output.rows = 0;
    input.columns = 0;
    input.rows = 0;
    output.emit("resize");
    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });

    const resizeRead = handle.read();
    output.emit("resize", { columns: 0, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 100, rows: 40 });

    output.emit("resize", { columns: 120, rows: 30 });
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 120, rows: 30 });
    expect(handle.dimensions).toEqual({ columns: 120, rows: 30 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("suppresses same-size resize events without blocking the next input", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const nextRead = handle.read();
    output.emit("resize");
    input.emit("data", Uint8Array.of(0x6b));
    await expect(nextRead).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x6b) });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("accepts an injected SIGWINCH source without installing process listeners", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const source = new FakeResizeSource();
    const processResizeListeners = process.listenerCount("SIGWINCH");
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: false,
      output,
      outputIsTTY: false,
      rawMode: false,
      resizeSource: source,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(source.listenerCount()).toBe(1);
    expect(process.listenerCount("SIGWINCH")).toBe(processResizeListeners);
    const resizeRead = handle.read();
    source.emit();
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 132, rows: 44 });
    expect(handle.dimensions).toEqual({ columns: 132, rows: 44 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(source.listenerCount()).toBe(0);
  });

  it("reads SIGWINCH dimensions from TTY stdin when stdout is proxied", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const source = new FakeResizeSource();
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      output,
      outputIsTTY: false,
      rawMode: false,
      resizeSource: source,
    });

    expect(handle.dimensions).toEqual({ columns: 70, rows: 20 });
    expect(handle.open(PLAIN_OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(source.listenerCount()).toBe(1);

    const resizeRead = handle.read();
    input.columns = 122;
    input.rows = 36;
    source.emit();
    await expect(resizeRead).resolves.toEqual({ outcome: "resize", columns: 122, rows: 36 });
    expect(handle.dimensions).toEqual({ columns: 122, rows: 36 });

    expect(handle.close(PLAIN_CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(source.listenerCount()).toBe(0);
  });

  it("coalesces a resize storm without overflowing or dropping keyboard input", async () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    for (let index = 0; index < 1024; index += 1) {
      target.columns = 81 + index;
      target.rows = 25 + (index % 100);
      output.emit("resize");
    }
    input.emit("data", Uint8Array.of(0x6b));

    await expect(handle.read()).resolves.toEqual({ outcome: "resize", columns: 1104, rows: 48 });
    await expect(handle.read()).resolves.toEqual({ outcome: "input", input: Uint8Array.of(0x6b) });
    expect(handle.dimensions).toEqual({ columns: 1104, rows: 48 });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("uses explicit dimensions before output and input stream dimensions", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.columns = 0;
    output.rows = 0;

    const explicit = createStdioTerminalHandle({
      dimensions: { columns: 132, rows: 44 },
      input,
      output,
    });
    expect(explicit.dimensions).toEqual({ columns: 132, rows: 44 });

    input.columns = 70;
    input.rows = 20;
    const fromInput = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      output,
      outputIsTTY: false,
    });
    expect(fromInput.dimensions).toEqual({ columns: 70, rows: 20 });
  });

  it("honors validated TTY hints when streams do not expose TTY flags", () => {
    const input = new FakeInput();
    input.isTTY = false;
    const output = new FakeOutput();
    output.isTTY = false;
    const handle = createStdioTerminalHandle({
      input,
      inputIsTTY: true,
      modes: { mouse: true },
      output,
      outputIsTTY: true,
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(input.rawCalls).toEqual([true]);
    expect(output.writes).toEqual([textBytes("\u001b[?1002h\u001b[?1006h")]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("enables requested xterm modes before input and restores paired modes on close", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { bracketedPaste: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([textBytes("\u001b[?1002h\u001b[?1006h\u001b[?2004h")]);

    input.emit("data", Uint8Array.from([0x1b, 0x5b, 0x3c]));
    expect(output.writes).toHaveLength(1);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes[0]).toEqual(textBytes("\u001b[?1002h\u001b[?1006h\u001b[?2004h"));
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes("\u001b[?2004l\u001b[?1006l\u001b[?1002l"),
    );
  });

  it("suspends and resumes physical stdio modes through the shared lease manager", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.modes.snapshot).toMatchObject({
      suspended: false,
      leases: [
        { mode: "mouse", surfaceId: "stdio-terminal", count: 1, state: "acquired" },
        { mode: "raw", surfaceId: "stdio-terminal", count: 1, state: "acquired" },
      ],
    });

    await expect(handle.modes.suspend()).resolves.toMatchObject({ errors: [] });
    expect(handle.modes.snapshot.suspended).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(output.writes.slice(1).map((bytes) => new TextDecoder().decode(bytes))).toEqual([
      "\u001b[?1006l\u001b[?1002l",
    ]);

    await expect(handle.modes.resume()).resolves.toMatchObject({ errors: [] });
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(output.writes.slice(2).map((bytes) => new TextDecoder().decode(bytes))).toEqual([
      "\u001b[?1002h\u001b[?1006h",
    ]);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.isRaw).toBe(false);
  });

  it("restores physical modes around opt-in job-control signals", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeJobControlSource();
    const lifecycle: string[] = [];
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      jobControl: true,
      jobControlResume: () => lifecycle.push("resume"),
      signalSource: signals,
      jobControlStop: () => lifecycle.push("stop"),
    });

    expect(handle.jobControlCapability).toBe("stop-and-restore");
    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.emit("SIGTSTP");
    expect(handle.modes.snapshot.suspended).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(lifecycle).toEqual(["stop"]);

    signals.emit("SIGCONT");
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(input.isRaw).toBe(true);
    expect(lifecycle).toEqual(["stop", "resume"]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("ignores unsolicited and duplicate job-control signals", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeJobControlSource();
    let stopCalls = 0;
    let resumeCalls = 0;
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      jobControl: true,
      jobControlResume: () => {
        resumeCalls += 1;
      },
      signalSource: signals,
      jobControlStop: () => {
        stopCalls += 1;
      },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    signals.emit("SIGCONT");
    signals.emit("SIGTSTP");
    signals.emit("SIGTSTP");
    signals.emit("SIGCONT");
    signals.emit("SIGCONT");

    expect(stopCalls).toBe(1);
    expect(resumeCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false, true]);
    expect(handle.modes.snapshot.suspended).toBe(false);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
  });

  it("pairs alternate-screen and cursor ownership on a TTY", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([
      textBytes("\u001b[?1049h\u001b[?25l\u001b[?1002h\u001b[?1006h\u001b[?2004h"),
    ]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes[0]).toEqual(
      textBytes("\u001b[?1049h\u001b[?25l\u001b[?1002h\u001b[?1006h\u001b[?2004h"),
    );
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes("\u001b[?2004l\u001b[?1006l\u001b[?1002l\u001b[?25h\u001b[?1049l"),
    );
  });

  it("fails closed for redirected output even when modes are requested", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    output.isTTY = false;
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("fails closed for a proxied redirected output", () => {
    const input = new FakeInput();
    const target = new FakeOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown => Reflect.get(value, property, receiver),
    });
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(target.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("fails closed for redirected input even when output is a TTY", () => {
    const input = new FakeInput();
    input.isTTY = false;
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("fails closed for malformed TTY and raw-mode hints", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const options = {
      input,
      inputIsTTY: true,
      modes: { mouse: true },
      output,
      outputIsTTY: true,
      rawMode: true,
    };
    Reflect.set(options, "inputIsTTY", "true");
    Reflect.set(options, "rawMode", "true");
    const handle = createStdioTerminalHandle(options);

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("refuses a route when output fails while enabling terminal modes", () => {
    const input = new FakeInput();
    const output = new OpeningErrorOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({
      outcome: "refused",
      reason: "stdio terminal cleanup failed: open: stdio output failed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([]);
    expect(output.writes).toEqual([
      textBytes("\u001b[?1002h\u001b[?1006h"),
      textBytes("\u001b[?1006l\u001b[?1002l"),
    ]);
  });

  it("keeps a plain route control-free even when streams are TTYs", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      rawMode: true,
    });

    expect(handle.open(PLAIN_OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
    expect(handle.close(PLAIN_CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.writes).toEqual([]);
    expect(input.rawCalls).toEqual([]);
  });

  it("restores modes and raw input when listener detachment fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.removeFailures.add("data");

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("detach:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.removeAttempts).toHaveLength(4);
  });

  it("restores modes and raw input when pausing fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failPause = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("pause:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("restores raw input when mode disable fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    output.failWrites = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("mode:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("detaches listeners when raw-mode restoration fails", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failRawRestore = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toMatchObject({ outcome: "uncertain" });
    expect(close).toHaveProperty("reason", expect.stringContaining("raw:"));
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("retries an uncertain cleanup after a transient raw-mode failure", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.failRawRestore = true;
    expect(handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });

    input.failRawRestore = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false, false]);
  });

  it("does not reuse a handle after a failed open", () => {
    const input = new FakeInput();
    input.failResume = true;
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(handle.open(OPEN_PLAN)).toEqual({
      outcome: "refused",
      reason: "stdio terminal handle is not new",
    });
    expect(output.writes).toHaveLength(2);
  });

  it("combines cleanup failures without allowing an unbounded reason", () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { bracketedPaste: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.removeFailures.add("data");
    input.failPause = true;
    input.failRawRestore = true;
    output.failWrites = true;

    const close = handle.close(CLOSE_PLAN);

    expect(close).toHaveProperty("outcome", "uncertain");
    expect(close).toHaveProperty("reason", expect.stringMatching(/^.{0,512}$/));
    expect(close).toHaveProperty(
      "reason",
      expect.stringMatching(/^stdio terminal cleanup failed: detach:.*pause:.*mode:.*raw:/),
    );
    expect(input.pauseCalls).toBe(1);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.removeAttempts).toHaveLength(4);
  });

  it("returns EOF and settles a pending read during deterministic cleanup", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const eofRead = handle.read();
    input.emit("end");
    await expect(eofRead).resolves.toEqual({ outcome: "eof" });
    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });

    const pendingInput = new FakeInput();
    const pendingHandle = createStdioTerminalHandle({
      input: pendingInput,
      output: new FakeOutput(),
      rawMode: false,
    });
    expect(pendingHandle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = pendingHandle.read();
    expect(pendingHandle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
    expect(pendingHandle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("restores owned modes when a PTY closes like a suspend or detach", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    input.emit("close");
    await expect(pendingRead).resolves.toEqual({ outcome: "eof" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes[0]).toEqual(
      textBytes("\u001b[?1049h\u001b[?25l\u001b[?1002h\u001b[?1006h\u001b[?2004h"),
    );
    expect(concatTestBytes(output.writes.slice(1))).toEqual(
      textBytes("\u001b[?2004l\u001b[?1006l\u001b[?1002l\u001b[?25h\u001b[?1049l"),
    );
  });

  it("drops injected reads after cleanup has started", async () => {
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    handle.enqueue({ outcome: "input", input: Uint8Array.of(0x61) });

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio terminal handle is closed",
    });
  });

  it("fails closed instead of silently dropping an input burst", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    for (let index = 0; index < 257; index += 1) {
      input.emit("data", Uint8Array.from([0x61]));
    }

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio input queue capacity exceeded",
    });
    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio input queue capacity exceeded",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("ignores data that arrives after EOF", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    input.emit("end");
    input.emit("data", Uint8Array.from([0x61]));

    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });
    await expect(handle.read()).resolves.toEqual({ outcome: "eof" });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("turns an output failure into a terminal-unavailable read and tears down listeners", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, modes: { mouse: true } });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    output.emit("error", new Error("broken pipe"));

    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output failed",
    });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output failed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(output.writes).toHaveLength(2);
  });

  it("turns an output close into a terminal-unavailable read", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const handle = createStdioTerminalHandle({ input, output, rawMode: false });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    const pendingRead = handle.read();
    output.emit("close");

    await expect(pendingRead).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio output closed",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("restores raw mode after SIGINT and keeps a second close side-effect free", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input,
      output,
      modes: { mouse: true },
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(signals.listenerAttached).toBe(true);
    signals.emit();

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio interrupted",
    });
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerAttached).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);

    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(output.writes).toHaveLength(2);
  });

  it("restores raw mode for an explicitly supported non-interrupt signal", async () => {
    const input = new FakeInput();
    const output = new FakeOutput();
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input,
      output,
      rawMode: true,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.emit("SIGHUP");

    await expect(handle.read()).resolves.toEqual({
      outcome: "unavailable",
      reason: "stdio interrupted",
    });
    expect(input.rawCalls).toEqual([true, false]);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
  });

  it("does not install a process SIGINT listener without explicit ownership", () => {
    const listenerCount = process.listenerCount("SIGINT");
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(process.listenerCount("SIGINT")).toBe(listenerCount);
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(process.listenerCount("SIGINT")).toBe(listenerCount);
  });

  it("removes an opt-in signal listener after a later open failure", () => {
    const signals = new FakeSignalSource();
    const output = new FakeOutput();
    output.failWrites = true;
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output,
      modes: { mouse: true },
      rawMode: false,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toMatchObject({ outcome: "refused" });
    expect(signals.listenerCount()).toBe(0);
    output.failWrites = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
  });

  it("retries an opt-in signal detach after a transient cleanup failure", () => {
    const signals = new FakeSignalSource();
    const handle = createStdioTerminalHandle({
      input: new FakeInput(),
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });

    expect(handle.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    signals.failRemove = true;
    expect(handle.close(CLOSE_PLAN)).toMatchObject({ outcome: "uncertain" });
    expect(signals.listenerCount()).toBe(1);

    signals.failRemove = false;
    expect(handle.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
  });

  it("cleans up every opt-in signal listener from concurrent handles", () => {
    const signals = new FakeSignalSource();
    const firstInput = new FakeInput();
    const secondInput = new FakeInput();
    const first = createStdioTerminalHandle({
      input: firstInput,
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });
    const second = createStdioTerminalHandle({
      input: secondInput,
      output: new FakeOutput(),
      rawMode: false,
      signalSource: signals,
    });

    expect(first.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(second.open(OPEN_PLAN)).toEqual({ outcome: "opened" });
    expect(signals.listenerCount()).toBe(2);

    expect(first.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(1);
    expect(second.close(CLOSE_PLAN)).toEqual({ outcome: "closed" });
    expect(signals.listenerCount()).toBe(0);
    expect(firstInput.listenerCount("data")).toBe(0);
    expect(secondInput.listenerCount("data")).toBe(0);
  });

  it("writes only through the injected stdout and waits for backpressure", async () => {
    const output = new FakeOutput();
    const terminal = createStdioTerminal({ input: new FakeInput(), output });
    const bytes = Uint8Array.from([1, 2, 3]);

    expect(terminal.sink).toBe(terminal.handle.sink);
    expect(terminal.sink.write(bytes, 1)).toEqual({ status: "accepted", acceptedBytes: 2 });
    expect(output.writes).toEqual([Uint8Array.from([2, 3])]);

    output.blockWrites = true;
    const blocked = createStdioWriter(output).write(bytes, 0);
    expect(blocked).toBeInstanceOf(Promise);
    output.emit("drain");
    await expect(blocked).resolves.toEqual({ status: "accepted", acceptedBytes: 3 });
    expect(output.writes).toEqual([Uint8Array.from([2, 3]), bytes]);
  });

  it("removes backpressure listeners after repeated accepted writes", () => {
    const output = new FakeOutput();
    const writer = createStdioWriter(output);

    for (let index = 0; index < 32; index += 1) {
      expect(writer.write(Uint8Array.of(index), 0)).toEqual({
        status: "accepted",
        acceptedBytes: 1,
      });
    }

    expect(output.listenerCount("drain")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
  });

  it("settles when stdout emits drain synchronously during a blocked write", async () => {
    const output = new FakeOutput();
    output.blockWrites = true;
    output.emitDrainDuringWrite = true;

    await expect(createStdioWriter(output).write(Uint8Array.of(1, 2, 3), 0)).resolves.toEqual({
      status: "accepted",
      acceptedBytes: 3,
    });
    expect(output.listenerCount("drain")).toBe(0);
  });

  it("propagates an error emitted synchronously by an accepted EventEmitter write", () => {
    const output = new SynchronousErrorOutput();

    expect(() => createStdioWriter(output).write(Uint8Array.of(1, 2, 3), 0)).toThrow(
      output.failure,
    );
    expect(output.listenerCount("drain")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
  });
});
