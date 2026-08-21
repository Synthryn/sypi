import type {
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalHandleReadResult,
} from "./host-node.ts";
import type { PlatformOpenPlan, PlatformTeardownPlan } from "./platform-adapter.ts";
import type { WriterSink, WriterWriteResult } from "./writer.ts";

const DEFAULT_RESIZE_COLUMNS = 80;
const DEFAULT_RESIZE_ROWS = 24;

export interface StdioInputStream {
  readonly isRaw?: boolean;
  readonly isTTY?: boolean;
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

export interface StdioTerminalOptions {
  readonly input?: StdioInputStream;
  readonly output?: StdioOutputStream;
  readonly rawMode?: boolean;
}

export interface StdioTerminal {
  readonly handle: StdioTerminalHandle;
  readonly sink: WriterSink;
}

type StdioHandleState = "closed" | "closing" | "new" | "open";
type PendingRead = (result: NodeTerminalHandleReadResult) => void;

export class StdioTerminalHandle implements NodeTerminalHandle {
  readonly #input: StdioInputStream;
  readonly #output: StdioOutputStream;
  readonly #rawMode: boolean;
  readonly #sink: WriterSink;
  readonly #queuedReads: NodeTerminalHandleReadResult[] = [];
  readonly #pendingReads: PendingRead[] = [];
  #closeResult: NodeTerminalHandleCloseResult | null = null;
  #eof = false;
  #openedRaw = false;
  #priorRaw = false;
  #state: StdioHandleState = "new";

  readonly #onData = (chunk: unknown): void => {
    const input = toInputBytes(chunk);
    if (input === null) {
      this.enqueue({ outcome: "unavailable", reason: "stdio input was not bytes or text" });
      return;
    }
    this.enqueue({ outcome: "input", input });
  };

  readonly #onEnd = (): void => {
    this.enqueue({ outcome: "eof" });
  };

  readonly #onError = (): void => {
    this.enqueue({ outcome: "unavailable", reason: "stdio input failed" });
  };

  readonly #onClose = (): void => {
    if (this.#state === "open" && !this.#eof) this.enqueue({ outcome: "eof" });
  };

  readonly #onResize = (...arguments_: unknown[]): void => {
    const first = arguments_[0];
    const dimensions = resizeDimensions(first, this.#output.columns, this.#output.rows);
    if (dimensions === null) return;
    this.enqueue({ outcome: "resize", ...dimensions });
  };

  constructor(options: StdioTerminalOptions = {}) {
    this.#input = options.input ?? process.stdin;
    this.#output = options.output ?? process.stdout;
    this.#rawMode = options.rawMode ?? true;
    this.#sink = createStdioWriter(this.#output);
  }

  get sink(): WriterSink {
    return this.#sink;
  }

  open(_plan: PlatformOpenPlan): NodeTerminalHandleOpenResult {
    if (this.#state !== "new") {
      return Object.freeze({ outcome: "refused", reason: "stdio terminal handle is not new" });
    }
    this.#priorRaw = this.#input.isRaw === true;
    try {
      this.#input.on("data", this.#onData);
      this.#input.on("end", this.#onEnd);
      this.#input.on("error", this.#onError);
      this.#input.on("close", this.#onClose);
      this.#output.on("resize", this.#onResize);
      if (this.#rawMode && this.#input.setRawMode !== undefined) {
        this.#openedRaw = true;
        this.#input.setRawMode(true);
      }
      this.#input.resume();
      this.#state = "open";
      return Object.freeze({ outcome: "opened" });
    } catch (cause: unknown) {
      const detachFailure = this.#detachStreams();
      const restoreFailure = this.#restoreInput();
      return Object.freeze({
        outcome: "refused",
        reason: describeCause(restoreFailure ?? detachFailure ?? cause),
      });
    }
  }

  read(): Promise<NodeTerminalHandleReadResult> {
    if (this.#state !== "open") {
      return Promise.resolve({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    }
    const queued = this.#queuedReads.shift();
    if (queued !== undefined) return Promise.resolve(queued);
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
    this.#state = "closing";
    let failure: unknown;
    failure = this.#detachStreams();
    try {
      this.#input.pause();
    } catch (cause: unknown) {
      failure ??= cause;
    }
    failure ??= this.#restoreInput();
    const result: NodeTerminalHandleCloseResult =
      failure === undefined
        ? Object.freeze({ outcome: "closed" })
        : Object.freeze({ outcome: "uncertain", reason: describeCause(failure) });
    this.#state = "closed";
    this.#closeResult = result;
    this.resolvePending({ outcome: "unavailable", reason: "stdio terminal handle is closed" });
    this.#queuedReads.length = 0;
    return result;
  }

  #detachStreams(): unknown {
    let failure: unknown;
    for (const [stream, event, listener] of [
      [this.#input, "data", this.#onData],
      [this.#input, "end", this.#onEnd],
      [this.#input, "error", this.#onError],
      [this.#input, "close", this.#onClose],
      [this.#output, "resize", this.#onResize],
    ] as const) {
      try {
        stream.removeListener(event, listener);
      } catch (cause: unknown) {
        failure ??= cause;
      }
    }
    return failure;
  }

  #restoreInput(): unknown {
    if (!this.#openedRaw) return undefined;
    this.#openedRaw = false;
    try {
      this.#input.setRawMode?.(this.#priorRaw);
      return undefined;
    } catch (cause: unknown) {
      return cause;
    }
  }

  enqueue(result: NodeTerminalHandleReadResult): void {
    if (result.outcome === "eof") this.#eof = true;
    const normalized = Object.freeze(result);
    const pending = this.#pendingReads.shift();
    if (pending !== undefined) {
      pending(normalized);
      return;
    }
    if (this.#queuedReads.length < 256) this.#queuedReads.push(normalized);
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
      const accepted = output.write(bytes.subarray(offset));
      if (accepted) return { status: "accepted", acceptedBytes: remaining };
      return waitForDrain(output).then(() => ({ status: "accepted", acceptedBytes: remaining }));
    },
  });
}

function waitForDrain(output: StdioOutputStream): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (cause?: unknown): void => {
      if (settled) return;
      settled = true;
      output.removeListener("drain", onDrain);
      output.removeListener("error", onError);
      output.removeListener("close", onClose);
      if (cause === undefined) resolve();
      else reject(cause);
    };
    const onDrain = (): void => {
      finish();
    };
    const onError = (cause: unknown): void => {
      finish(cause instanceof Error ? cause : new Error("stdio output failed"));
    };
    const onClose = (): void => {
      finish(new Error("stdio output closed before drain"));
    };
    output.on("drain", onDrain);
    output.on("error", onError);
    output.on("close", onClose);
  });
}

function toInputBytes(value: unknown): Uint8Array | null {
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return Uint8Array.from(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  return null;
}

function resizeDimensions(
  value: unknown,
  fallbackColumns: number | undefined,
  fallbackRows: number | undefined,
): Readonly<{ readonly columns: number; readonly rows: number }> | null {
  const record = isRecord(value) ? value : null;
  const columns = positiveDimension(record?.columns ?? fallbackColumns ?? DEFAULT_RESIZE_COLUMNS);
  const rows = positiveDimension(record?.rows ?? fallbackRows ?? DEFAULT_RESIZE_ROWS);
  return columns === null || rows === null ? null : Object.freeze({ columns, rows });
}

function positiveDimension(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : "stdio terminal cleanup failed";
}
