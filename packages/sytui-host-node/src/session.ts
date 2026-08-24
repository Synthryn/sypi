import type {
  InputCompositionOptions,
  InputParserEvent,
  InputParserFeedOptions,
  InputParserFeedResult,
  InputParserLimits,
  InputParserSignal,
} from "./index.ts";
import {
  ModeLeaseError,
  ModeLeaseManager,
  type ModeLeaseToken,
  type ModeLeaseRequest,
  type ModeLeaseSnapshot,
  type ModeRestoreReport,
  type ModeSurfaceKind,
  type TerminalMode,
} from "./mode-lease.ts";
import {
  WriterError,
  type SerializedWriter,
  type WriterReceipt,
  type WriterSnapshot,
} from "./writer.ts";

export type TerminalSessionState =
  | "new"
  | "opening"
  | "active"
  | "suspended"
  | "desynchronized"
  | "recovering"
  | "failed"
  | "closing"
  | "closed";

export type SessionRecoveryState = "full-frame-required" | "none";

export type TerminalSessionErrorCode =
  | "SYTUI_SESSION_INVALID_STATE"
  | "SYTUI_SESSION_OPEN_FAILURE"
  | "SYTUI_SESSION_WRITE_FAILURE"
  | "SYTUI_SESSION_RECOVERY_REQUIRED"
  | "SYTUI_SESSION_ROUTE_MISMATCH"
  | "SYTUI_SESSION_RESTORE_FAILURE"
  | "SYTUI_SESSION_CLOSED";

export class TerminalSessionError extends Error {
  readonly code: TerminalSessionErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: TerminalSessionErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "TerminalSessionError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface SessionParser {
  readonly limits?: Readonly<Pick<InputParserLimits, "maxInputBytes">>;
  readonly pendingDeadlineAtMs?: number | null;
  advance?(atMs: number): readonly InputParserEvent[];
  compositionStart?(preedit?: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionStart?(
    preedit?: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionUpdate?(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionUpdate?(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionEnd?(text: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionEnd?(
    text: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionCancel?(atMs?: number): readonly InputParserEvent[];
  feed(input: Uint8Array | string, options?: InputParserFeedOptions): InputParserFeedResult;
  eof(atMs?: number): readonly InputParserEvent[];
  resize(columns: number, rows: number, atMs?: number): readonly InputParserEvent[];
  signal(signal: InputParserSignal, atMs?: number): readonly InputParserEvent[];
  beginRoute(
    routeGeneration: string,
    options?: Readonly<{ readonly atMs?: number }>,
  ): readonly InputParserEvent[];
  reset(): void;
}

export interface TerminalSessionOptions {
  readonly parser: SessionParser;
  readonly writer: SerializedWriter;
  readonly modes?: ModeLeaseManager;
  readonly surfaceId?: string;
  readonly surfaceKind?: ModeSurfaceKind;
  readonly initialModes?: readonly TerminalMode[];
  readonly routeGeneration?: string;
}

export interface SessionOutput {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly bytes: Uint8Array;
  readonly routeGeneration?: string;
  readonly completeFrame: boolean;
  readonly recoveryBytes?: Uint8Array;
}

export interface SessionOutputReceipt {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly outcome: WriterReceipt["outcome"];
  readonly acceptedByteOffset: number;
  readonly baselineFrameId: string | null;
  readonly recoveryState: SessionRecoveryState;
  readonly state: TerminalSessionState;
  readonly writer: WriterReceipt;
}

export interface SessionCloseReport {
  readonly state: "closed";
  readonly modeReport: ModeRestoreReport;
  readonly writer: WriterSnapshot;
  readonly errors: readonly TerminalSessionError[];
}

export interface TerminalSessionSnapshot {
  readonly state: TerminalSessionState;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly routeGeneration: string;
  readonly baselineFrameId: string | null;
  readonly recoveryState: SessionRecoveryState;
  readonly mode: ModeLeaseSnapshot;
  readonly writer: WriterSnapshot;
}

export class TerminalSession {
  readonly #parser: SessionParser;
  readonly #writer: SerializedWriter;
  readonly #modes: ModeLeaseManager;
  readonly #surfaceId: string;
  readonly #surfaceKind: ModeSurfaceKind;
  readonly #initialModes: readonly TerminalMode[];
  readonly #routeGeneration: { value: string };
  readonly #modeTokens: ModeLeaseToken[] = [];
  #state: TerminalSessionState = "new";
  #recoveryState: SessionRecoveryState = "full-frame-required";
  #baselineFrameId: string | null = null;
  #lifecycleGeneration = 0;
  #lifecycleTail: Promise<void> = Promise.resolve();
  #closeReport: SessionCloseReport | null = null;
  #closeOperation: Promise<SessionCloseReport> | null = null;
  #openOperation: Promise<TerminalSessionSnapshot> | null = null;

  constructor(options: TerminalSessionOptions) {
    this.#parser = options.parser;
    this.#writer = options.writer;
    this.#modes = options.modes ?? new ModeLeaseManager();
    this.#surfaceId = validateSurfaceId(options.surfaceId ?? "session");
    this.#surfaceKind = options.surfaceKind ?? "fullscreen";
    this.#initialModes = Object.freeze([...(options.initialModes ?? [])]);
    this.#routeGeneration = { value: validateRouteGeneration(options.routeGeneration ?? "0") };
  }

  /** The writer owned by this session, used to validate assembled host roots. */
  get writer(): SerializedWriter {
    return this.#writer;
  }

  /** The mode manager shared by the terminal session and its host boundary. */
  get modes(): ModeLeaseManager {
    return this.#modes;
  }

  get snapshot(): TerminalSessionSnapshot {
    return Object.freeze({
      state: this.#state,
      surfaceId: this.#surfaceId,
      surfaceKind: this.#surfaceKind,
      routeGeneration: this.#routeGeneration.value,
      baselineFrameId: this.#baselineFrameId,
      recoveryState: this.#recoveryState,
      mode: this.#modes.snapshot,
      writer: this.#writer.snapshot,
    });
  }

  get pendingInputDeadlineAtMs(): number | null {
    return this.#parser.pendingDeadlineAtMs ?? null;
  }

  /**
   * The parser's per-feed byte budget. Hosts use this to drain a large
   * terminal read in bounded chunks without asking the parser to retain the
   * entire read at once.
   */
  get inputChunkBytes(): number {
    const configured = this.#parser.limits?.maxInputBytes;
    if (configured === undefined || !Number.isSafeInteger(configured) || configured <= 0) {
      return 65_536;
    }
    return configured;
  }

  advanceInput(atMs: number): readonly InputParserEvent[] {
    this.assertInteractive();
    return this.#parser.advance?.(atMs) ?? [];
  }

  open(): Promise<TerminalSessionSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    if (this.#state === "opening" && this.#openOperation !== null) return this.#openOperation;
    if (this.#state !== "new") {
      return Promise.reject(
        new TerminalSessionError(
          "SYTUI_SESSION_INVALID_STATE",
          "a new or active session",
          this.#state,
          "open a session only once",
        ),
      );
    }
    this.#state = "opening";
    const operation = this.openExclusive();
    let tracked: Promise<TerminalSessionSnapshot>;
    tracked = operation.then(
      (snapshot) => {
        if (this.#openOperation === tracked) this.#openOperation = null;
        return snapshot;
      },
      (cause: unknown) => {
        if (this.#openOperation === tracked) this.#openOperation = null;
        throw cause;
      },
    );
    this.#openOperation = tracked;
    return tracked;
  }

  private async openExclusive(): Promise<TerminalSessionSnapshot> {
    try {
      for (const mode of this.#initialModes) {
        await this.acquireModeInternal(mode, {});
        if (this.#state !== "opening") {
          throw new TerminalSessionError(
            this.#state === "closing" || this.#state === "closed"
              ? "SYTUI_SESSION_CLOSED"
              : "SYTUI_SESSION_INVALID_STATE",
            "an opening terminal session",
            this.#state,
            "finish opening before closing or changing the session state",
          );
        }
      }
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      if (this.#state === "opening") this.#state = "failed";
      if (this.#closeOperation === null) await this.close();
      throw toSessionError(cause, "open");
    }
  }

  feedInput(
    input: Uint8Array | string,
    options: InputParserFeedOptions = {},
  ): InputParserFeedResult {
    this.assertInteractive();
    if (options.routeGeneration !== undefined) this.assertRoute(options.routeGeneration);
    return this.#parser.feed(input, { ...options, routeGeneration: this.#routeGeneration.value });
  }

  eof(atMs?: number): readonly InputParserEvent[] {
    this.assertInteractive();
    return this.#parser.eof(atMs);
  }

  compositionEnd(text: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionEnd(
    text: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionEnd(
    text: string,
    cursorOrOptions?: number | Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[] {
    this.assertInteractive();
    const parser = this.#parser;
    if (parser.compositionEnd === undefined) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a parser with native IME composition support",
        "configured parser does not expose compositionEnd",
        "configure InputParser or forward the composition payload through the parser adapter",
      );
    }
    return typeof cursorOrOptions === "number"
      ? parser.compositionEnd(text, cursorOrOptions, atMs)
      : parser.compositionEnd(text, cursorOrOptions, atMs);
  }

  compositionStart(preedit?: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionStart(
    preedit?: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionStart(
    preedit = "",
    cursorOrOptions: number | Readonly<InputCompositionOptions> = {},
    atMs?: number,
  ): readonly InputParserEvent[] {
    this.assertInteractive();
    const parser = this.#parser;
    if (parser.compositionStart === undefined) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a parser with native IME composition support",
        "configured parser does not expose compositionStart",
        "configure InputParser or forward the composition payload through the parser adapter",
      );
    }
    return typeof cursorOrOptions === "number"
      ? parser.compositionStart(preedit, cursorOrOptions, atMs)
      : parser.compositionStart(preedit, cursorOrOptions, atMs);
  }

  compositionUpdate(preedit: string, cursor?: number, atMs?: number): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    options?: Readonly<InputCompositionOptions>,
    atMs?: number,
  ): readonly InputParserEvent[];
  compositionUpdate(
    preedit: string,
    cursorOrOptions: number | Readonly<InputCompositionOptions> = {},
    atMs?: number,
  ): readonly InputParserEvent[] {
    this.assertInteractive();
    const parser = this.#parser;
    if (parser.compositionUpdate === undefined) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a parser with native IME composition support",
        "configured parser does not expose compositionUpdate",
        "configure InputParser or forward the composition payload through the parser adapter",
      );
    }
    return typeof cursorOrOptions === "number"
      ? parser.compositionUpdate(preedit, cursorOrOptions, atMs)
      : parser.compositionUpdate(preedit, cursorOrOptions, atMs);
  }

  compositionCancel(atMs?: number): readonly InputParserEvent[] {
    this.assertInteractive();
    const parser = this.#parser;
    if (parser.compositionCancel === undefined) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a parser with native IME composition support",
        "configured parser does not expose compositionCancel",
        "configure InputParser or forward the composition payload through the parser adapter",
      );
    }
    return parser.compositionCancel(atMs);
  }

  resize(columns: number, rows: number, atMs?: number): readonly InputParserEvent[] {
    this.assertInteractive();
    const events = this.#parser.resize(columns, rows, atMs);
    if (hasEvent(events, "resize")) this.invalidateBaseline();
    return events;
  }

  signal(signal: InputParserSignal, atMs?: number): readonly InputParserEvent[] {
    this.assertInteractive();
    const events = this.#parser.signal(signal, atMs);
    if (signal === "window-change" && hasEvent(events, "signal")) this.invalidateBaseline();
    return events;
  }

  beginRoute(
    routeGeneration: string,
    options: Readonly<{ readonly atMs?: number }> = {},
  ): readonly InputParserEvent[] {
    this.assertInteractive();
    const nextGeneration = validateRouteGeneration(routeGeneration);
    const events = this.#parser.beginRoute(nextGeneration, options);
    if (events.some((event) => event.type === "error")) return events;
    this.#routeGeneration.value = nextGeneration;
    this.invalidateBaseline();
    return events;
  }

  async acquireMode(
    mode: TerminalMode,
    request: Readonly<Partial<ModeLeaseRequest>> = {},
  ): Promise<ModeLeaseToken> {
    this.assertInteractive();
    return this.acquireModeInternal(mode, request);
  }

  private async acquireModeInternal(
    mode: TerminalMode,
    request: Readonly<Partial<ModeLeaseRequest>>,
  ): Promise<ModeLeaseToken> {
    const token = await this.#modes.acquire(mode, {
      surfaceId: request.surfaceId ?? this.#surfaceId,
      surfaceKind: request.surfaceKind ?? this.#surfaceKind,
    });
    this.#modeTokens.push(token);
    return token;
  }

  async send(output: SessionOutput): Promise<SessionOutputReceipt> {
    this.assertOutputState();
    validateOutput(output);
    const lifecycleGeneration = this.#lifecycleGeneration;
    if (output.routeGeneration !== undefined) this.assertRoute(output.routeGeneration);
    if (this.#recoveryState === "full-frame-required" && !output.completeFrame) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_RECOVERY_REQUIRED",
        "a complete frame after invalidation or uncertain output",
        "incremental output while a full frame is required",
        "rebuild and submit a complete frame",
      );
    }
    if (this.#state === "desynchronized") {
      if (!output.completeFrame) {
        throw new TerminalSessionError(
          "SYTUI_SESSION_RECOVERY_REQUIRED",
          "a complete recovery frame",
          "ordinary output while desynchronized",
          "submit a complete frame before resuming ordinary output",
        );
      }
      this.#writer.recover();
      this.#state = "recovering";
    }
    const writer = await this.#writer.submit({
      transactionId: output.transactionId,
      bytes: output.bytes,
      ...(output.recoveryBytes === undefined ? {} : { recoveryBytes: output.recoveryBytes }),
    });
    if (lifecycleGeneration !== this.#lifecycleGeneration) {
      if (writer.outcome !== "completed" && this.#state !== "closing" && this.#state !== "closed") {
        this.#baselineFrameId = null;
        this.#recoveryState = "full-frame-required";
        this.#state = "failed";
      }
    } else {
      if (writer.outcome === "completed") {
        this.#baselineFrameId = output.targetFrameId;
        this.#recoveryState = "none";
        this.#state = "active";
      } else if (writer.outcome === "desynchronized") {
        this.#baselineFrameId = null;
        this.#recoveryState = "full-frame-required";
        this.#state = "desynchronized";
      } else {
        this.#baselineFrameId = null;
        this.#recoveryState = "full-frame-required";
        this.#state = "failed";
      }
    }
    return Object.freeze({
      transactionId: output.transactionId,
      targetFrameId: output.targetFrameId,
      outcome: writer.outcome,
      acceptedByteOffset: writer.acceptedByteOffset,
      baselineFrameId: this.#baselineFrameId,
      recoveryState: this.#recoveryState,
      state: this.#state,
      writer,
    });
  }

  async flushWriter(): Promise<WriterSnapshot> {
    this.assertOutputState();
    return this.#writer.flush().then((snapshot) => Object.freeze(snapshot));
  }

  async suspend(): Promise<ModeRestoreReport> {
    this.assertInteractive();
    try {
      this.#writer.suspend();
      this.#state = "suspended";
      this.invalidateBaseline();
    } catch (cause: unknown) {
      this.#state = "failed";
      throw toSessionError(cause, "suspend");
    }
    return this.enqueueLifecycle(async () => {
      try {
        const report = await this.#modes.suspend();
        if (report.errors.length > 0 && this.#state === "suspended") this.#state = "failed";
        return report;
      } catch (cause: unknown) {
        if (this.#state === "suspended") this.#state = "failed";
        throw toSessionError(cause, "suspend");
      }
    });
  }

  /**
   * Transition to the suspended state without yielding to the event loop.
   *
   * Job-control signal handlers use this narrow path after the physical mode
   * manager has restored the terminal. Keeping the session and writer state in
   * lockstep prevents a repaint from submitting output between SIGTSTP and the
   * process stop.
   */
  suspendSync(): ModeRestoreReport {
    this.assertInteractive();
    try {
      this.#writer.suspend();
      this.#state = "suspended";
      this.invalidateBaseline();
      const report = this.#modes.suspendSync();
      if (report.errors.length > 0 && this.#state === "suspended") this.#state = "failed";
      return report;
    } catch (cause: unknown) {
      this.#state = "failed";
      throw toSessionError(cause, "suspend");
    }
  }

  async resume(): Promise<ModeRestoreReport> {
    if (this.#state !== "suspended") {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a suspended session",
        this.#state,
        "resume only after suspend or detach",
      );
    }
    const lifecycleGeneration = this.#lifecycleGeneration;
    return this.enqueueLifecycle(async () => {
      try {
        const report = await this.#modes.resume();
        if (report.errors.length > 0) {
          if (this.#state === "suspended") this.#state = "failed";
          return report;
        }
        if (lifecycleGeneration !== this.#lifecycleGeneration || this.#state !== "suspended") {
          return report;
        }
        this.#writer.resume();
        this.#state = "active";
        this.invalidateBaseline();
        return report;
      } catch (cause: unknown) {
        if (this.#state === "suspended") this.#state = "failed";
        throw toSessionError(cause, "resume");
      }
    });
  }

  /** Re-enable a suspended session without yielding to the event loop. */
  resumeSync(): ModeRestoreReport {
    if (this.#state !== "suspended") {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "a suspended session",
        this.#state,
        "resume only after suspend or detach",
      );
    }
    const lifecycleGeneration = this.#lifecycleGeneration;
    try {
      const report = this.#modes.resumeSync();
      if (report.errors.length > 0) {
        if (this.#state === "suspended") this.#state = "failed";
        return report;
      }
      if (lifecycleGeneration !== this.#lifecycleGeneration || this.#state !== "suspended") {
        return report;
      }
      this.#writer.resume();
      this.#state = "active";
      this.invalidateBaseline();
      return report;
    } catch (cause: unknown) {
      if (this.#state === "suspended") this.#state = "failed";
      throw toSessionError(cause, "resume");
    }
  }

  async detach(): Promise<ModeRestoreReport> {
    return this.suspend();
  }

  async reattach(): Promise<ModeRestoreReport> {
    return this.resume();
  }

  async fail(cause: unknown): Promise<SessionCloseReport> {
    if (this.#state === "closed") {
      const report = this.#closeReport;
      if (report === null) {
        throw new TerminalSessionError(
          "SYTUI_SESSION_CLOSED",
          "a closed session with a close report",
          "closed session without a close report",
          "create a fresh terminal session",
        );
      }
      const error = toSessionError(cause, "failure");
      return Object.freeze({
        ...report,
        errors: Object.freeze([...report.errors, error]),
      });
    }
    this.#state = "failed";
    this.invalidateBaseline();
    const report = await this.close();
    const error = toSessionError(cause, "failure");
    return Object.freeze({
      ...report,
      errors: Object.freeze([...report.errors, error]),
    });
  }

  close(): Promise<SessionCloseReport> {
    if (this.#closeReport !== null) return Promise.resolve(this.#closeReport);
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#state = "closing";
    this.invalidateBaseline();
    const operation = this.enqueueLifecycle(() => this.closeExclusive());
    this.#closeOperation = operation;
    return operation;
  }

  private async closeExclusive(): Promise<SessionCloseReport> {
    const errors: TerminalSessionError[] = [];
    for (let index = this.#modeTokens.length - 1; index >= 0; index -= 1) {
      const token = this.#modeTokens[index];
      if (token === undefined) continue;
      try {
        const result = await token.release();
        if (result.error !== null) errors.push(toSessionError(result.error, "restore"));
      } catch (cause: unknown) {
        errors.push(toSessionError(cause, "restore"));
      }
    }
    let modeReport: ModeRestoreReport;
    try {
      modeReport = await this.#modes.close();
    } catch (cause: unknown) {
      errors.push(toSessionError(cause, "restore"));
      modeReport = Object.freeze({ restored: [], errors: [] });
    }
    errors.push(...modeReport.errors.map((error) => toSessionError(error, "restore")));
    let writer: WriterSnapshot;
    try {
      writer = await this.#writer.close();
    } catch (cause: unknown) {
      errors.push(toSessionError(cause, "close writer"));
      writer = this.#writer.snapshot;
    }
    try {
      this.#parser.reset();
    } catch (cause: unknown) {
      errors.push(toSessionError(cause, "restore"));
    }
    this.#state = "closed";
    this.#closeReport = Object.freeze({
      state: "closed",
      modeReport,
      writer,
      errors: Object.freeze(errors),
    });
    return this.#closeReport;
  }

  private assertInteractive(): void {
    if (this.#state === "closed") {
      throw new TerminalSessionError(
        "SYTUI_SESSION_CLOSED",
        "an open terminal session",
        "closed session",
        "create a new terminal session",
      );
    }
    if (this.#state !== "active") {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "an active terminal session",
        this.#state,
        "open or resume the session before using terminal input",
      );
    }
  }

  private assertOutputState(): void {
    if (this.#state === "closed") {
      throw new TerminalSessionError(
        "SYTUI_SESSION_CLOSED",
        "an open terminal session",
        "closed session",
        "create a new terminal session",
      );
    }
    if (
      this.#state === "failed" ||
      this.#state === "closing" ||
      this.#state === "new" ||
      this.#state === "suspended"
    ) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_INVALID_STATE",
        "an active or recovering terminal session",
        this.#state,
        "open a healthy session before submitting output",
      );
    }
  }

  private assertRoute(routeGeneration: string): void {
    if (routeGeneration !== this.#routeGeneration.value) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_ROUTE_MISMATCH",
        this.#routeGeneration.value,
        routeGeneration,
        "drop stale bytes and relabel input for the current route",
      );
    }
  }

  private invalidateBaseline(): void {
    this.#lifecycleGeneration += 1;
    this.#baselineFrameId = null;
    this.#recoveryState = "full-frame-required";
  }

  private enqueueLifecycle<Value>(operation: () => Value | PromiseLike<Value>): Promise<Value> {
    const run = this.#lifecycleTail.then(operation, operation);
    this.#lifecycleTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function validateSurfaceId(value: string): string {
  if (value.length === 0 || value.length > 128) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a bounded non-empty surface ID",
      "invalid surface ID",
      "provide a surface ID of at most 128 characters",
    );
  }
  return value;
}

function validateRouteGeneration(value: string): string {
  if (value.length === 0 || value.length > 64) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_ROUTE_MISMATCH",
      "a bounded non-empty route generation",
      "invalid route generation",
      "provide a route generation of at most 64 characters",
    );
  }
  return value;
}

function validateOutput(output: unknown): asserts output is SessionOutput {
  if (!isRecord(output)) {
    throw malformedOutputError();
  }
  if (
    typeof output.transactionId !== "string" ||
    typeof output.targetFrameId !== "string" ||
    output.transactionId.length === 0 ||
    output.targetFrameId.length === 0
  ) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_WRITE_FAILURE",
      "bounded transaction and target frame IDs",
      "missing output identity",
      "provide non-empty output identities",
    );
  }
  if (
    !(output.bytes instanceof Uint8Array) ||
    typeof output.completeFrame !== "boolean" ||
    (output.routeGeneration !== undefined && typeof output.routeGeneration !== "string") ||
    (output.recoveryBytes !== undefined && !(output.recoveryBytes instanceof Uint8Array))
  ) {
    throw malformedOutputError();
  }
}

function malformedOutputError(): TerminalSessionError {
  return new TerminalSessionError(
    "SYTUI_SESSION_WRITE_FAILURE",
    "a typed terminal output payload",
    "malformed output payload",
    "provide output bytes and frame metadata with the declared types",
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasEvent(events: readonly InputParserEvent[], type: InputParserEvent["type"]): boolean {
  return events.some((event) => event.type === type);
}

function toSessionError(cause: unknown, operation: string): TerminalSessionError {
  if (cause instanceof TerminalSessionError) return cause;
  if (cause instanceof WriterError) {
    return new TerminalSessionError(
      "SYTUI_SESSION_WRITE_FAILURE",
      cause.expected,
      cause.received,
      cause.remedy,
    );
  }
  if (cause instanceof ModeLeaseError) {
    return new TerminalSessionError(
      operation === "restore" ? "SYTUI_SESSION_RESTORE_FAILURE" : "SYTUI_SESSION_OPEN_FAILURE",
      cause.expected,
      cause.received,
      cause.remedy,
    );
  }
  return new TerminalSessionError(
    operation === "restore" || operation === "close writer"
      ? "SYTUI_SESSION_RESTORE_FAILURE"
      : operation === "open"
        ? "SYTUI_SESSION_OPEN_FAILURE"
        : "SYTUI_SESSION_WRITE_FAILURE",
    `successful session ${operation}`,
    cause instanceof Error ? cause.message : "unknown session failure",
    "inspect the typed failure and create a fresh terminal route",
  );
}
