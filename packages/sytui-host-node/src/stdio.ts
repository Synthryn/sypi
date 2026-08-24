import type {
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalHandleReadResult,
} from "./host-node.ts";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  readStreamDimensions,
  type PlatformOpenPlan,
  type PlatformTeardownPlan,
  type TerminalDimensions,
} from "./platform-adapter.ts";
import {
  isInputRemainderEmpty,
  takeInputBytes,
  toInputRemainder,
  type InputRemainder,
} from "./input-parser-utils.ts";
import {
  inputRemainderByteLength,
  inputRemainderByteLengthWithOverflow,
} from "./input-parser-remainder.ts";
import type { WriterSink, WriterWriteResult } from "./writer.ts";

const ALTERNATE_SCREEN_ENABLE = "\u001b[?1049h";
const ALTERNATE_SCREEN_DISABLE = "\u001b[?1049l";
const CURSOR_HIDE = "\u001b[?25l";
const CURSOR_SHOW = "\u001b[?25h";
const MOUSE_ENABLE = "\u001b[?1002h\u001b[?1006h";
const MOUSE_DISABLE = "\u001b[?1006l\u001b[?1002l";
const BRACKETED_PASTE_ENABLE = "\u001b[?2004h";
const BRACKETED_PASTE_DISABLE = "\u001b[?2004l";
const MAX_CLEANUP_REASON_LENGTH = 512;
const MAX_QUEUED_READS = 256;
const MAX_INPUT_CHUNK_BYTES = 65_536;
const MAX_QUEUED_INPUT_BYTES = 4_194_304;
const INPUT_QUEUE_OVERFLOW_REASON = "stdio input queue capacity exceeded";

type StdioTerminalMode = "alternateScreen" | "bracketedPaste" | "cursor" | "mouse";

interface StdioTerminalModeSequences {
  readonly disable: string;
  readonly enable: string;
}

const MODE_SEQUENCES: Readonly<Record<StdioTerminalMode, StdioTerminalModeSequences>> =
  Object.freeze({
    alternateScreen: Object.freeze({
      disable: ALTERNATE_SCREEN_DISABLE,
      enable: ALTERNATE_SCREEN_ENABLE,
    }),
    bracketedPaste: Object.freeze({
      disable: BRACKETED_PASTE_DISABLE,
      enable: BRACKETED_PASTE_ENABLE,
    }),
    cursor: Object.freeze({ disable: CURSOR_SHOW, enable: CURSOR_HIDE }),
    mouse: Object.freeze({ disable: MOUSE_DISABLE, enable: MOUSE_ENABLE }),
  });

export interface StdioInputStream {
  readonly columns?: number;
  readonly isRaw?: boolean;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  setRawMode?(enabled: boolean): unknown;
}

export interface StdioOutputStream {
  readonly columns?: number;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  write(bytes: Uint8Array): boolean;
}

/** Explicit owner for POSIX resize notifications such as process SIGWINCH. */
export interface StdioResizeSource {
  readonly columns?: number;
  readonly rows?: number;
  on(event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: "SIGWINCH", listener: (...arguments_: unknown[]) => void): unknown;
}

interface StdioSignalSource {
  on(event: "SIGINT", listener: () => void): unknown;
  removeListener(event: "SIGINT", listener: () => void): unknown;
}

export interface StdioTerminalOptions {
  /** Trusted initial dimensions supplied by the owning host boundary. */
  readonly dimensions?: TerminalDimensions;
  readonly input?: StdioInputStream;
  /** Override stream TTY detection when the host has already validated it. */
  readonly inputIsTTY?: boolean;
  readonly modes?: Readonly<{
    readonly alternateScreen?: boolean;
    readonly bracketedPaste?: boolean;
    readonly cursor?: boolean;
    readonly mouse?: boolean;
  }>;
  readonly output?: StdioOutputStream;
  /** Override stream TTY detection when the host has already validated it. */
  readonly outputIsTTY?: boolean;
  readonly rawMode?: boolean;
  /**
   * Optional controlling-terminal resize source. The host owns the source and
   * must provide a SIGWINCH-compatible event; no process listener is installed
   * unless this boundary is explicitly supplied.
   */
  readonly resizeSource?: StdioResizeSource;
  /**
   * Opt into a low-level process signal boundary. The high-level facade does
   * not pass this option because `runApp` owns process signals and `createApp`
   * is explicitly caller-managed.
   */
  readonly signalSource?: StdioSignalSource;
}

export interface StdioTerminal {
  readonly handle: StdioTerminalHandle;
  readonly sink: WriterSink;
}

type StdioHandleState = "closed" | "closing" | "new" | "open";
type PendingRead = (result: NodeTerminalHandleReadResult) => void;
type CleanupStage = "detach" | "mode" | "open" | "pause" | "raw";

interface QueuedInput {
  readonly outcome: "input";
  readonly input: Uint8Array;
  readonly remainder: InputRemainder;
  readonly retainedBytes: number;
}

type QueuedRead =
  | Exclude<NodeTerminalHandleReadResult, { readonly outcome: "input" }>
  | QueuedInput;

interface CleanupFailure {
  readonly cause: unknown;
  readonly stage: CleanupStage;
}

export class StdioTerminalHandle implements NodeTerminalHandle {
  readonly #input: StdioInputStream;
  readonly #inputIsTTY: boolean;
  readonly #modes: readonly StdioTerminalMode[];
  readonly #output: StdioOutputStream;
  readonly #outputIsTTY: boolean;
  readonly #rawMode: boolean;
  readonly #resizeSource: StdioResizeSource | null;
  readonly #signalSource: StdioSignalSource | null;
  readonly #sink: WriterSink;
  readonly #queuedReads: QueuedRead[] = [];
  readonly #pendingReads: PendingRead[] = [];
  #activeModes: readonly StdioTerminalMode[] = [];
  #closeResult: NodeTerminalHandleCloseResult | null = null;
  #eof = false;
  #queueFailure: string | null = null;
  #openedModes = false;
  #openedRaw = false;
  #openRawMode = false;
  #priorRaw = false;
  #queuedInputBytes = 0;
  #queuedLosslessReads = 0;
  #queuedResizeIndex = -1;
  #dimensions: TerminalDimensions;
  #outputResizeAttached = false;
  #resizeSourceAttached = false;
  #signalAttached = false;
  #state: StdioHandleState = "new";

  readonly #onData = (chunk: unknown): void => {
    const input = toInputRemainderValue(chunk);
    if (input === null) {
      this.enqueue({ outcome: "unavailable", reason: "stdio input was not bytes or text" });
      return;
    }
    this.#enqueueInput(input);
  };

  readonly #onEnd = (): void => {
    this.enqueue({ outcome: "eof" });
  };

  readonly #onError = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio input failed");
      return;
    }
    if (this.#state === "new") this.#queueFailure ??= "stdio input failed";
  };

  readonly #onClose = (): void => {
    if (this.#state === "open" && !this.#eof) this.enqueue({ outcome: "eof" });
  };

  readonly #onOutputError = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio output failed");
      return;
    }
    if (this.#state === "new") this.#queueFailure ??= "stdio output failed";
  };

  readonly #onOutputClose = (): void => {
    if (this.#state === "open") {
      this.#failAndClose("stdio output closed");
      return;
    }
    if (this.#state === "new") this.#queueFailure ??= "stdio output closed";
  };

  readonly #onSignal = (): void => {
    if (this.#state === "open") this.#failAndClose("stdio interrupted");
  };

  readonly #onResize = (...arguments_: unknown[]): void => {
    const dimensions = resizeDimensions(
      arguments_,
      this.#output,
      this.#input,
      this.#resizeSource,
      this.#outputIsTTY,
      this.#inputIsTTY,
      this.#dimensions,
    );
    if (dimensions === null || sameDimensions(this.#dimensions, dimensions)) return;
    this.#dimensions = dimensions;
    this.enqueue({ outcome: "resize", ...dimensions });
  };

  constructor(options: StdioTerminalOptions = {}) {
    this.#input = options.input ?? process.stdin;
    this.#output = options.output ?? process.stdout;
    const inputIsTTY = providedBoolean(options.inputIsTTY, streamIsTTY(this.#input));
    const outputIsTTY = providedBoolean(options.outputIsTTY, streamIsTTY(this.#output));
    this.#inputIsTTY = inputIsTTY;
    this.#outputIsTTY = outputIsTTY;
    const interactive = inputIsTTY && outputIsTTY;
    this.#modes = enabledModes(options.modes, interactive);
    this.#rawMode = interactive && providedBoolean(options.rawMode, true);
    this.#signalSource = options.signalSource ?? null;
    this.#resizeSource = options.resizeSource ?? null;
    this.#dimensions =
      parseTerminalDimensions(options.dimensions) ??
      (outputIsTTY ? readStreamDimensions(this.#output) : null) ??
      (inputIsTTY ? readStreamDimensions(this.#input) : null) ??
      DEFAULT_TERMINAL_DIMENSIONS;
    this.#sink = createStdioWriter(this.#output);
  }

  get sink(): WriterSink {
    return this.#sink;
  }

  get dimensions(): TerminalDimensions {
    return this.#dimensions;
  }

  open(plan: PlatformOpenPlan): NodeTerminalHandleOpenResult {
    if (this.#state !== "new") {
      return Object.freeze({ outcome: "refused", reason: "stdio terminal handle is not new" });
    }
    this.#priorRaw = streamIsRaw(this.#input);
    this.#activeModes = plan.kind === "open-plain" ? [] : this.#modes;
    this.#openRawMode = plan.kind !== "open-plain" && this.#rawMode;
    try {
      this.#openedModes = this.#activeModes.length > 0;
      if (this.#signalSource !== null) {
        this.#signalSource.on("SIGINT", this.#onSignal);
        this.#signalAttached = true;
      }
      this.#output.on("error", this.#onOutputError);
      this.#output.on("close", this.#onOutputClose);
      this.#writeModes(true);
      if (this.#queueFailure !== null) throw new Error(this.#queueFailure);
      this.#input.on("data", this.#onData);
      this.#input.on("end", this.#onEnd);
      this.#input.on("error", this.#onError);
      this.#input.on("close", this.#onClose);
      if (this.#outputIsTTY) {
        this.#output.on("resize", this.#onResize);
        this.#outputResizeAttached = true;
      }
      if (this.#resizeSource !== null) {
        this.#resizeSource.on("SIGWINCH", this.#onResize);
        this.#resizeSourceAttached = true;
      }
      if (this.#openRawMode && typeof this.#input.setRawMode === "function") {
        this.#openedRaw = true;
        this.#input.setRawMode(true);
      }
      this.#input.resume();
      if (this.#queueFailure !== null) throw new Error(this.#queueFailure);
      this.#state = "open";
      return Object.freeze({ outcome: "opened" });
    } catch (cause: unknown) {
      const failures: CleanupFailure[] = [];
      this.#detachSignal(failures);
      this.#detachStreams(failures);
      recordCleanupFailure(failures, "pause", () => {
        this.#input.pause();
      });
      recordCleanupFailure(failures, "mode", () => this.#restoreModes());
      recordCleanupFailure(failures, "raw", () => this.#restoreInput());
      failures.push({ cause, stage: "open" });
      this.#state = "closed";
      if (!failures.some(({ stage }) => stage !== "open")) {
        this.#closeResult = Object.freeze({ outcome: "closed" });
      }
      return Object.freeze({
        outcome: "refused",
        reason: describeCleanupFailures(failures),
      });
    }
  }

  read(): Promise<NodeTerminalHandleReadResult> {
    if (this.#queueFailure !== null) {
      return Promise.resolve({ outcome: "unavailable", reason: this.#queueFailure });
    }
    if (this.#state !== "open") {
      return Promise.resolve({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    }
    const queued = this.#queuedReads.shift();
    if (queued !== undefined) {
      if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex -= 1;
      if (queued.outcome === "resize") this.#queuedResizeIndex = -1;
      if (queued.outcome !== "resize") this.#queuedLosslessReads -= 1;
      if (queued.outcome !== "input") return Promise.resolve(queued);
      this.#queuedInputBytes -= queued.retainedBytes;
      if (!isInputRemainderEmpty(queued.remainder)) {
        const continuation = admittedInput(
          queued.remainder,
          queued.retainedBytes - queued.input.byteLength,
        );
        if (continuation !== null) {
          this.#queuedReads.unshift(continuation);
          this.#queuedInputBytes += continuation.retainedBytes;
          this.#queuedLosslessReads += 1;
          if (this.#queuedResizeIndex >= 0) this.#queuedResizeIndex += 1;
        }
      }
      return Promise.resolve({ outcome: "input", input: queued.input });
    }
    if (this.#eof) return Promise.resolve({ outcome: "eof" });
    return new Promise<NodeTerminalHandleReadResult>((resolve) => {
      this.#pendingReads.push(resolve);
    });
  }

  close(_plan: PlatformTeardownPlan): NodeTerminalHandleCloseResult {
    if (this.#closeResult !== null) return this.#closeResult;
    if (this.#state === "new") {
      this.#state = "closed";
      this.#closeResult = Object.freeze({ outcome: "closed" });
      return this.#closeResult;
    }
    return this.#closeInternal();
  }

  #closeInternal(): NodeTerminalHandleCloseResult {
    this.#state = "closing";
    const failures: CleanupFailure[] = [];
    this.#detachSignal(failures);
    this.#detachStreams(failures);
    recordCleanupFailure(failures, "pause", () => {
      this.#input.pause();
    });
    recordCleanupFailure(failures, "mode", () => this.#restoreModes());
    recordCleanupFailure(failures, "raw", () => this.#restoreInput());
    const result: NodeTerminalHandleCloseResult =
      failures.length === 0
        ? Object.freeze({ outcome: "closed" })
        : Object.freeze({ outcome: "uncertain", reason: describeCleanupFailures(failures) });
    this.#state = "closed";
    if (result.outcome === "closed") this.#closeResult = result;
    this.resolvePending({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    this.#queuedReads.length = 0;
    this.#queuedInputBytes = 0;
    this.#queuedLosslessReads = 0;
    this.#queuedResizeIndex = -1;
    return result;
  }

  #failAndClose(reason: string): void {
    if (this.#state !== "open") return;
    this.#fail(reason);
    this.#closeInternal();
  }

  #detachStreams(failures: CleanupFailure[]): void {
    for (const [stream, event, listener] of [
      [this.#input, "data", this.#onData],
      [this.#input, "end", this.#onEnd],
      [this.#input, "error", this.#onError],
      [this.#input, "close", this.#onClose],
      [this.#output, "error", this.#onOutputError],
      [this.#output, "close", this.#onOutputClose],
      [this.#output, "resize", this.#onResize],
    ] as const) {
      try {
        stream.removeListener(event, listener);
        if (stream === this.#output && event === "resize" && this.#outputResizeAttached) {
          this.#outputResizeAttached = false;
        }
      } catch (cause: unknown) {
        failures.push({ cause, stage: "detach" });
      }
    }
    const resizeSource = this.#resizeSource;
    if (this.#resizeSourceAttached && resizeSource !== null) {
      try {
        resizeSource.removeListener("SIGWINCH", this.#onResize);
        this.#resizeSourceAttached = false;
      } catch (cause: unknown) {
        failures.push({ cause, stage: "detach" });
      }
    }
  }

  #detachSignal(failures: CleanupFailure[]): void {
    const signalSource = this.#signalSource;
    if (!this.#signalAttached || signalSource === null) return;
    try {
      signalSource.removeListener("SIGINT", this.#onSignal);
      this.#signalAttached = false;
    } catch (cause: unknown) {
      failures.push({ cause, stage: "detach" });
    }
  }

  #restoreInput(): unknown {
    if (!this.#openedRaw) return undefined;
    try {
      this.#input.setRawMode?.(this.#priorRaw);
      this.#openedRaw = false;
      return undefined;
    } catch (cause: unknown) {
      return cause;
    }
  }

  #restoreModes(): unknown {
    if (!this.#openedModes) return undefined;
    try {
      this.#writeModes(false);
      this.#openedModes = false;
      return undefined;
    } catch (cause: unknown) {
      return cause;
    }
  }

  #writeModes(enabled: boolean): void {
    const modes = enabled ? this.#activeModes : this.#activeModes.toReversed();
    const sequences = modes
      .map((mode) => MODE_SEQUENCES[mode][enabled ? "enable" : "disable"])
      .map((sequence) => new TextEncoder().encode(sequence));
    const bytes = concatBytes(sequences);
    if (bytes.byteLength > 0) this.#output.write(bytes);
  }

  enqueue(result: NodeTerminalHandleReadResult): void {
    if (this.#queueFailure !== null || this.#state === "closing" || this.#state === "closed") {
      return;
    }
    if (this.#eof && result.outcome !== "eof") return;
    if (result.outcome === "eof") this.#eof = true;
    if (result.outcome === "input") {
      this.#enqueueInput(toInputRemainder(result.input));
      return;
    }
    if (result.outcome === "resize") {
      this.#enqueueResize(result);
      return;
    }
    const normalized = Object.freeze(result);
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(normalized);
      return;
    }
    if (this.#queuedLosslessReads >= MAX_QUEUED_READS) {
      this.#queuedReads.length = 0;
      this.#queuedInputBytes = 0;
      this.#queuedLosslessReads = 0;
      this.#queuedResizeIndex = -1;
      this.#queueFailure = INPUT_QUEUE_OVERFLOW_REASON;
      return;
    }
    this.#queuedReads.push(normalized);
    this.#queuedLosslessReads += 1;
  }

  #enqueueResize(
    result: Extract<NodeTerminalHandleReadResult, { readonly outcome: "resize" }>,
  ): void {
    const normalized = Object.freeze(result);
    if (this.#queuedResizeIndex >= 0) {
      this.#queuedReads[this.#queuedResizeIndex] = normalized;
      return;
    }
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(normalized);
      return;
    }
    this.#queuedResizeIndex = this.#queuedReads.length;
    this.#queuedReads.push(normalized);
  }

  #enqueueQueuedInput(input: QueuedInput): void {
    if (
      this.#queuedLosslessReads >= MAX_QUEUED_READS ||
      this.#queuedInputBytes + input.retainedBytes > MAX_QUEUED_INPUT_BYTES
    ) {
      this.#fail(INPUT_QUEUE_OVERFLOW_REASON);
      return;
    }
    this.#queuedReads.push(input);
    this.#queuedInputBytes += input.retainedBytes;
    this.#queuedLosslessReads += 1;
  }

  #enqueueInput(input: InputRemainder): void {
    if (
      this.#queueFailure !== null ||
      this.#state === "closing" ||
      this.#state === "closed" ||
      this.#eof
    ) {
      return;
    }
    const retainedBytes = inputRemainderByteLengthWithOverflow(input, MAX_QUEUED_INPUT_BYTES);
    if (retainedBytes > MAX_QUEUED_INPUT_BYTES) {
      this.#fail(INPUT_QUEUE_OVERFLOW_REASON);
      return;
    }
    const admitted = admittedInput(input, retainedBytes);
    if (admitted === null) return;
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(Object.freeze({ outcome: "input", input: admitted.input }));
      if (!isInputRemainderEmpty(admitted.remainder)) {
        const continuation = admittedInput(
          admitted.remainder,
          admitted.retainedBytes - admitted.input.byteLength,
        );
        if (continuation !== null) this.#enqueueQueuedInput(continuation);
      }
      return;
    }
    this.#enqueueQueuedInput(admitted);
  }

  #fail(reason: string): void {
    if (this.#queueFailure !== null || this.#eof) return;
    this.#queueFailure = reason;
    this.#queuedReads.length = 0;
    this.resolvePending({ outcome: "unavailable", reason });
    this.#queuedInputBytes = 0;
    this.#queuedLosslessReads = 0;
    this.#queuedResizeIndex = -1;
  }

  resolvePending(result: NodeTerminalHandleReadResult): void {
    while (this.#pendingReads.length > 0) {
      this.#pendingReads.shift()?.(result);
    }
  }
}

export function createStdioTerminalHandle(options: StdioTerminalOptions = {}): StdioTerminalHandle {
  return new StdioTerminalHandle(options);
}

export function createStdioTerminal(options: StdioTerminalOptions = {}): StdioTerminal {
  const handle = new StdioTerminalHandle(options);
  return Object.freeze({ handle, sink: handle.sink });
}

export function createStdioWriter(output: StdioOutputStream = process.stdout): WriterSink {
  return Object.freeze({
    write: (bytes: Uint8Array, offset: number): WriterWriteResult | Promise<WriterWriteResult> => {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.byteLength) {
        throw new RangeError("stdio writer offset must be within the byte range");
      }
      const remaining = bytes.byteLength - offset;
      if (remaining === 0) return { status: "accepted", acceptedBytes: 0 };
      const drain = waitForDrain(output);
      let accepted: boolean;
      try {
        accepted = output.write(bytes.subarray(offset));
      } catch (cause: unknown) {
        drain.cancel();
        throw cause;
      }
      if (accepted) {
        const failure = drain.failure;
        drain.cancel();
        if (failure !== undefined) throw failure;
        return { status: "accepted", acceptedBytes: remaining };
      }
      return drain.promise.then(() => {
        if (drain.failure !== undefined) throw drain.failure;
        return { status: "accepted", acceptedBytes: remaining };
      });
    },
  });
}

interface DrainWait {
  readonly cancel: () => void;
  readonly failure: Error | undefined;
  readonly promise: Promise<void>;
}

function waitForDrain(output: StdioOutputStream): DrainWait {
  let settled = false;
  let failure: Error | undefined;
  let resolvePromise: (() => void) | undefined;
  const onDrain = (): void => {
    finish();
  };
  const onError = (cause: unknown): void => {
    finish(cause instanceof Error ? cause : new Error("stdio output failed"));
  };
  const onClose = (): void => {
    finish(new Error("stdio output closed before drain"));
  };
  const finish = (cause?: Error): void => {
    if (settled) return;
    settled = true;
    failure = cause;
    output.removeListener("drain", onDrain);
    output.removeListener("error", onError);
    output.removeListener("close", onClose);
    resolvePromise?.();
  };
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  output.on("drain", onDrain);
  output.on("error", onError);
  output.on("close", onClose);
  return Object.freeze({
    cancel: finish,
    get failure(): Error | undefined {
      return failure;
    },
    promise,
  });
}

function enabledModes(
  modes: StdioTerminalOptions["modes"],
  outputIsTTY: boolean,
): readonly StdioTerminalMode[] {
  if (!outputIsTTY) return Object.freeze([]);
  const enabled: StdioTerminalMode[] = [];
  if (modes?.alternateScreen === true) enabled.push("alternateScreen");
  if (modes?.cursor === true) enabled.push("cursor");
  if (modes?.mouse === true) enabled.push("mouse");
  if (modes?.bracketedPaste === true) enabled.push("bracketedPaste");
  return Object.freeze(enabled);
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function toInputRemainderValue(value: unknown): InputRemainder | null {
  if (typeof value === "string" || value instanceof Uint8Array) return toInputRemainder(value);
  if (value instanceof ArrayBuffer) return toInputRemainder(new Uint8Array(value));
  return null;
}

function admittedInput(
  input: InputRemainder,
  retainedBytes = inputRemainderByteLength(input, MAX_QUEUED_INPUT_BYTES),
): QueuedInput | null {
  const taken = takeInputBytes(input, MAX_INPUT_CHUNK_BYTES, retainedBytes);
  if (taken.bytes.byteLength === 0) return null;
  return Object.freeze({
    outcome: "input" as const,
    input: taken.bytes,
    remainder: taken.remainder,
    retainedBytes,
  });
}

function resizeDimensions(
  arguments_: readonly unknown[],
  output: StdioOutputStream,
  input: StdioInputStream,
  resizeSource: StdioResizeSource | null,
  outputIsTTY: boolean,
  inputIsTTY: boolean,
  lastValid: TerminalDimensions,
): TerminalDimensions | null {
  if (arguments_.length > 0) {
    return parseTerminalDimensions(arguments_[0]);
  }
  return (
    (outputIsTTY ? readStreamDimensions(output) : null) ??
    (inputIsTTY ? readStreamDimensions(input) : null) ??
    (resizeSource === null ? null : readStreamDimensions(resizeSource)) ??
    lastValid
  );
}

function sameDimensions(first: TerminalDimensions, second: TerminalDimensions): boolean {
  return first.columns === second.columns && first.rows === second.rows;
}

function providedBoolean(value: unknown, fallback: boolean): boolean {
  return value === undefined ? fallback : value === true;
}

function streamIsTTY(stream: StdioInputStream | StdioOutputStream): boolean {
  try {
    return stream.isTTY === true;
  } catch {
    return false;
  }
}

function streamIsRaw(stream: StdioInputStream): boolean {
  try {
    return stream.isRaw === true;
  } catch {
    return false;
  }
}

function recordCleanupFailure(
  failures: CleanupFailure[],
  stage: CleanupStage,
  operation: () => unknown,
): void {
  try {
    const cause = operation();
    if (cause !== undefined) failures.push({ cause, stage });
  } catch (cause: unknown) {
    failures.push({ cause, stage });
  }
}

function describeCleanupFailures(failures: readonly CleanupFailure[]): string {
  const details = failures
    .map(({ cause, stage }) => `${stage}: ${describeCause(cause)}`)
    .join("; ");
  const reason = `stdio terminal cleanup failed: ${details}`;
  return reason.length <= MAX_CLEANUP_REASON_LENGTH
    ? reason
    : `${reason.slice(0, MAX_CLEANUP_REASON_LENGTH - 3)}...`;
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error && cause.message.length > 0) return cause.message;
  return "operation failed";
}
