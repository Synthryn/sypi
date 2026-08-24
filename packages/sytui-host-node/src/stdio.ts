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
import {
  ModeLeaseManager,
  type ModeLeaseError,
  type ModeController,
  type ModeRestoreReport,
} from "./mode-lease.ts";
import { fromTerminalMode, toTerminalMode, type StdioTerminalMode } from "./stdio-mode.ts";
import { StdioInputLifecycle } from "./stdio-input-lifecycle.ts";
import { createStdioWriter } from "./stdio-writer.ts";
import type { WriterSink } from "./writer.ts";
import { resolveStdioProcessSignals, type StdioProcessSignal } from "./stdio-signals.ts";

export type { StdioProcessSignal } from "./stdio-signals.ts";

const MODE_SEQUENCES: Readonly<
  Record<StdioTerminalMode, Readonly<{ readonly disable: string; readonly enable: string }>>
> = Object.freeze({
  alternateScreen: Object.freeze({ disable: "\u001b[?1049l", enable: "\u001b[?1049h" }),
  bracketedPaste: Object.freeze({ disable: "\u001b[?2004l", enable: "\u001b[?2004h" }),
  cursor: Object.freeze({ disable: "\u001b[?25h", enable: "\u001b[?25l" }),
  mouse: Object.freeze({
    disable: "\u001b[?1006l\u001b[?1002l",
    enable: "\u001b[?1002h\u001b[?1006h",
  }),
});

const MAX_CLEANUP_REASON_LENGTH = 512;
const MAX_QUEUED_READS = 256;
const MAX_INPUT_CHUNK_BYTES = 65_536;
const MAX_QUEUED_INPUT_BYTES = 4_194_304;
const INPUT_QUEUE_OVERFLOW_REASON = "stdio input queue capacity exceeded";

export interface StdioInputStream {
  readonly columns?: number;
  readonly isRaw?: boolean;
  /** Return whether the stream is paused when the host supports flow inspection. */
  readonly isPaused?: () => boolean;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  setRawMode?(enabled: boolean): unknown;
}

/** Controls whether the terminal host may change stdin flow state. */
export type StdioInputOwnership = "borrowed" | "owned";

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

export interface StdioSignalSource {
  on(event: StdioProcessSignal, listener: () => void): unknown;
  removeListener(event: StdioProcessSignal, listener: () => void): unknown;
  /** Signals known to be supported by this process boundary. */
  readonly supportedSignals?: readonly StdioProcessSignal[];
}

export interface StdioJobControlSignalSource {
  on(event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown;
  removeListener(event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown;
}

export interface StdioTerminalOptions {
  /** Trusted initial dimensions supplied by the owning host boundary. */
  readonly dimensions?: TerminalDimensions;
  readonly input?: StdioInputStream;
  /**
   * `owned` starts and pauses stdin for the terminal lifecycle. `borrowed`
   * leaves an already-flowing stream untouched and restores an observed paused
   * state when the terminal closes. Owned is the compatibility default.
   */
  readonly inputOwnership?: StdioInputOwnership;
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
  /** Logical surface identity shared with a TerminalSession lease. */
  readonly surfaceId?: string;
  /** Opt into synchronous mode restoration around job-control signals. */
  readonly jobControl?: boolean;
  /** Optional owner callback that performs the actual process stop after restore. */
  readonly jobControlStop?: () => void;
  /** Runs after physical modes are reacquired when the process resumes. */
  readonly jobControlResume?: () => void;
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
  /** Explicit owner for job-control signal restoration and resume. */
  readonly jobControlSource?: StdioJobControlSignalSource;
}

export type StdioJobControlCapability = "disabled" | "restore-only" | "stop-and-restore";

export interface StdioTerminal {
  readonly handle: StdioTerminalHandle;
  /** Physical mode ownership shared with the owning TerminalSession. */
  readonly modes: ModeLeaseManager;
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
  readonly #inputFlow: StdioInputLifecycle;
  readonly #inputIsTTY: boolean;
  readonly #modes: readonly StdioTerminalMode[];
  readonly #modeManager: ModeLeaseManager;
  readonly #surfaceId: string;
  readonly #output: StdioOutputStream;
  readonly #outputIsTTY: boolean;
  readonly #rawMode: boolean;
  readonly #signalSource: StdioSignalSource | null;
  readonly #jobControlSource: StdioJobControlSignalSource | null;
  readonly #jobControl: boolean;
  readonly #jobControlStop: (() => void) | null;
  readonly #jobControlResume: (() => void) | null;
  readonly #resizeSource: StdioResizeSource | null;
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
  #queuedLosslessReads = 0;
  #queuedResizeIndex = -1;
  #queuedInputBytes = 0;
  #dimensions: TerminalDimensions;
  #outputResizeAttached = false;
  #resizeSourceAttached = false;
  readonly #attachedSignals = new Set<StdioProcessSignal>();
  #jobControlAttached = false;
  #jobControlPhase: "active" | "suspended" | "suspending" | "resuming" = "active";
  #modeBatch: Uint8Array[] | null = null;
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

  readonly #onSuspendSignal = (): void => {
    if (this.#state !== "open" || this.#jobControlPhase !== "active") return;
    this.#jobControlPhase = "suspending";
    try {
      const report = this.#modeManager.suspendSync();
      if (report.errors.length > 0)
        return this.#failAndClose(describeModeReport("stdio suspend failed", report));
      this.#input.pause();
      // Mark the physical boundary suspended before invoking the owner. The
      // owner may synchronously deliver another signal while it stops the
      // process; that signal must not replay session restoration.
      this.#jobControlPhase = "suspended";
      this.#jobControlStop?.();
    } catch (cause: unknown) {
      this.#failAndClose(`stdio suspend failed: ${describeCause(cause)}`);
    }
  };

  readonly #onContinueSignal = (): void => {
    if (this.#state !== "open" || this.#jobControlPhase !== "suspended") return;
    this.#jobControlPhase = "resuming";
    try {
      const report = this.#modeManager.resumeSync();
      if (report.errors.length > 0)
        return this.#failAndClose(describeModeReport("stdio resume failed", report));
      this.#jobControlResume?.();
      this.#input.resume();
      this.#jobControlPhase = "active";
    } catch (cause: unknown) {
      this.#failAndClose(`stdio resume failed: ${describeCause(cause)}`);
    }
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
    this.#inputFlow = new StdioInputLifecycle(this.#input, options.inputOwnership);
    this.#output = options.output ?? process.stdout;
    const inputIsTTY = providedBoolean(options.inputIsTTY, streamIsTTY(this.#input));
    const outputIsTTY = providedBoolean(options.outputIsTTY, streamIsTTY(this.#output));
    this.#inputIsTTY = inputIsTTY;
    this.#outputIsTTY = outputIsTTY;
    const interactive = inputIsTTY && outputIsTTY;
    this.#modes = enabledModes(options.modes, interactive);
    this.#surfaceId = options.surfaceId ?? "stdio-terminal";
    this.#rawMode = interactive && providedBoolean(options.rawMode, true);
    this.#signalSource = options.signalSource ?? null;
    this.#jobControlSource = options.jobControlSource ?? null;
    this.#jobControl = options.jobControl === true;
    this.#jobControlStop = options.jobControlStop ?? null;
    this.#jobControlResume = options.jobControlResume ?? null;
    this.#resizeSource = options.resizeSource ?? null;
    this.#dimensions =
      parseTerminalDimensions(options.dimensions) ??
      (outputIsTTY ? readStreamDimensions(this.#output) : null) ??
      (inputIsTTY ? readStreamDimensions(this.#input) : null) ??
      DEFAULT_TERMINAL_DIMENSIONS;
    this.#sink = createStdioWriter(this.#output);
    this.#modeManager = new ModeLeaseManager(this.createModeController());
  }

  get sink(): WriterSink {
    return this.#sink;
  }

  get inputOwnership(): StdioInputOwnership {
    return this.#inputFlow.ownership;
  }

  get modes(): ModeLeaseManager {
    return this.#modeManager;
  }

  get jobControlCapability(): StdioJobControlCapability {
    if (!this.#jobControl) return "disabled";
    return this.#jobControlStop === null ? "restore-only" : "stop-and-restore";
  }

  get dimensions(): TerminalDimensions {
    return this.#dimensions;
  }

  open(plan: PlatformOpenPlan): NodeTerminalHandleOpenResult {
    if (this.#state !== "new") {
      return Object.freeze({ outcome: "refused", reason: "stdio terminal handle is not new" });
    }
    this.#activeModes = plan.kind === "open-plain" ? [] : this.#modes;
    this.#openRawMode = plan.kind !== "open-plain" && this.#rawMode;
    try {
      this.#openedModes = this.#activeModes.length > 0;
      if (this.#signalSource !== null) {
        for (const signal of supportedSignals(this.#signalSource)) {
          this.#signalSource.on(signal, this.#onSignal);
          this.#attachedSignals.add(signal);
        }
      }
      const jobControlSource = this.#resolveJobControlSource();
      if (this.#jobControl && jobControlSource !== null) {
        jobControlSource.on("SIGTSTP", this.#onSuspendSignal);
        this.#jobControlAttached = true;
        jobControlSource.on("SIGCONT", this.#onContinueSignal);
      }
      this.#output.on("error", this.#onOutputError);
      this.#output.on("close", this.#onOutputClose);
      this.#modeBatch = [];
      for (const mode of this.#activeModes) {
        this.#modeManager.acquireSync(toTerminalMode(mode), {
          surfaceId: this.#surfaceId,
          surfaceKind: "fullscreen",
        });
      }
      this.#flushModeBatch();
      if (this.#queueFailure !== null) throw new Error(this.#queueFailure);
      if (this.#openRawMode && typeof this.#input.setRawMode === "function") {
        this.#modeManager.acquireSync("raw", {
          surfaceId: this.#surfaceId,
          surfaceKind: "fullscreen",
        });
        this.#openedRaw = true;
      }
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
      this.#inputFlow.start();
      if (this.#queueFailure !== null) throw new Error(this.#queueFailure);
      this.#state = "open";
      return Object.freeze({ outcome: "opened" });
    } catch (cause: unknown) {
      const failures: CleanupFailure[] = [];
      this.#detachSignal(failures);
      this.#detachStreams(failures);
      recordCleanupFailure(failures, "pause", () => this.#inputFlow.release());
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
    recordCleanupFailure(failures, "pause", () => this.#inputFlow.release());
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
    const jobControlSource = this.#resolveJobControlSource();
    if (this.#attachedSignals.size === 0 && !this.#jobControlAttached) return;
    if (signalSource !== null) {
      for (const signal of this.#attachedSignals) {
        try {
          signalSource.removeListener(signal, this.#onSignal);
          this.#attachedSignals.delete(signal);
        } catch (cause: unknown) {
          failures.push({ cause, stage: "detach" });
        }
      }
    }
    if (this.#jobControlAttached && jobControlSource !== null) {
      try {
        jobControlSource.removeListener("SIGTSTP", this.#onSuspendSignal);
        jobControlSource.removeListener("SIGCONT", this.#onContinueSignal);
        this.#jobControlAttached = false;
      } catch (cause: unknown) {
        failures.push({ cause, stage: "detach" });
      }
    }
  }

  #restoreInput(): unknown {
    if (!this.#openedRaw) {
      this.#closeModeManagerIfIdle();
      return undefined;
    }
    try {
      const report = this.#modeManager.restoreModeSync("raw");
      if (report.errors.length > 0) throw modeReportError(report);
      this.#openedRaw = false;
      this.#closeModeManagerIfIdle();
    } catch (cause: unknown) {
      return cause;
    }
  }

  #resolveJobControlSource(): StdioJobControlSignalSource | null {
    if (this.#jobControlSource !== null) return this.#jobControlSource;
    if (this.#signalSource === null) return null;
    return asJobControlSignalSource(this.#signalSource);
  }

  #restoreModes(): unknown {
    if (!this.#openedModes) return undefined;
    try {
      const failures: ModeLeaseError[] = [];
      for (const mode of this.#activeModes.toReversed()) {
        const report = this.#modeManager.restoreModeSync(toTerminalMode(mode));
        failures.push(...report.errors);
      }
      if (failures.length > 0) throw modeReportError({ restored: [], errors: failures });
      this.#openedModes = false;
    } catch (cause: unknown) {
      return cause;
    }
  }

  private createModeController(): ModeController {
    return {
      read: (mode) => {
        if (mode === "raw") return streamIsRaw(this.#input) ? "enabled" : "disabled";
        return "unknown";
      },
      set: (mode, enabled) => {
        if (mode === "raw") {
          if (typeof this.#input.setRawMode !== "function") {
            throw new Error("stdio input does not support raw mode");
          }
          this.#input.setRawMode(enabled);
          return;
        }
        const stdioMode = fromTerminalMode(mode);
        if (stdioMode === null) throw new Error(`stdio mode is not supported: ${mode}`);
        const sequence = MODE_SEQUENCES[stdioMode][enabled ? "enable" : "disable"];
        const bytes = new TextEncoder().encode(sequence);
        if (this.#modeBatch !== null) {
          this.#modeBatch.push(bytes);
          return;
        }
        this.#output.write(bytes);
      },
    };
  }

  #flushModeBatch(): void {
    const batch = this.#modeBatch;
    this.#modeBatch = null;
    if (batch === null) return;
    const bytes = concatBytes(batch);
    if (bytes.byteLength > 0) this.#output.write(bytes);
  }

  #closeModeManagerIfIdle(): void {
    if (
      this.#modeManager.snapshot.leases.some(
        (lease) => lease.count > 0 || lease.state === "restoring",
      )
    ) {
      return;
    }
    const report = this.#modeManager.closeSync();
    if (report.errors.length > 0) throw modeReportError(report);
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
  return Object.freeze({ handle, modes: handle.modes, sink: handle.sink });
}

export { createStdioWriter } from "./stdio-writer.ts";

function supportedSignals(source: StdioSignalSource): readonly StdioProcessSignal[] {
  return resolveStdioProcessSignals(source.supportedSignals);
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
    const eventDimensions = parseTerminalDimensions(arguments_[0]);
    if (eventDimensions !== null) return eventDimensions;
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

function asJobControlSignalSource(value: StdioSignalSource): StdioJobControlSignalSource | null {
  const on = Reflect.get(value, "on");
  const removeListener = Reflect.get(value, "removeListener");
  if (typeof on !== "function" || typeof removeListener !== "function") return null;
  return Object.freeze({
    on: (event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown =>
      Reflect.apply(on, value, [event, listener]),
    removeListener: (event: "SIGTSTP" | "SIGCONT", listener: () => void): unknown =>
      Reflect.apply(removeListener, value, [event, listener]),
  });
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

function modeReportError(report: ModeRestoreReport): Error {
  const details = report.errors.map((error) => error.message).join("; ");
  return new Error(details.length > 0 ? details : "mode restoration failed");
}

function describeModeReport(prefix: string, report: ModeRestoreReport): string {
  const details = report.errors.map((error) => error.message).join("; ");
  return details.length > 0 ? `${prefix}: ${details}` : prefix;
}
