const MAX_SAFE_QUEUE_BYTES = 4_194_304;
export const SYNCHRONIZED_OUTPUT_DISABLE_BYTES = Object.freeze([
  0x1b, 0x5b, 0x3f, 0x32, 0x30, 0x32, 0x36, 0x6c,
]);

export type WriterState =
  | "idle"
  | "writing"
  | "backpressure"
  | "suspended"
  | "desynchronized"
  | "failed"
  | "closed";

export type WriterWriteStatus = "accepted" | "blocked" | "uncertain";

export interface WriterWriteResult {
  readonly status: WriterWriteStatus;
  readonly acceptedBytes: number;
}

export interface WriterSink {
  write(bytes: Uint8Array, offset: number): WriterWriteResult | Promise<WriterWriteResult>;
  close?(): void | Promise<void>;
}

export interface WriterLimits {
  readonly maxTransactionBytes: number;
  readonly maxQueuedTransactions: number;
  readonly maxQueuedBytes: number;
}

export const DEFAULT_WRITER_LIMITS: Readonly<WriterLimits> = Object.freeze({
  maxTransactionBytes: MAX_SAFE_QUEUE_BYTES,
  maxQueuedTransactions: 64,
  maxQueuedBytes: MAX_SAFE_QUEUE_BYTES,
});

export type WriterErrorCode =
  | "SYTUI_WRITER_CLOSED"
  | "SYTUI_WRITER_FAILED"
  | "SYTUI_WRITER_SUSPENDED"
  | "SYTUI_WRITER_DESYNCHRONIZED"
  | "SYTUI_WRITER_TRANSACTION_LIMIT"
  | "SYTUI_WRITER_QUEUE_LIMIT"
  | "SYTUI_WRITER_INVALID_RESULT"
  | "SYTUI_WRITER_SINK_FAILURE";

export class WriterError extends Error {
  readonly code: WriterErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: WriterErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "WriterError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface WriterSubmission {
  readonly transactionId: string;
  readonly bytes: Uint8Array;
  readonly recoveryBytes?: Uint8Array;
}

export type WriterOutcome = "completed" | "desynchronized" | "failed";

export interface WriterReceipt {
  readonly transactionId: string;
  readonly outcome: WriterOutcome;
  readonly acceptedByteOffset: number;
  readonly writerState: WriterState;
  readonly error: WriterError | null;
}

export interface WriterSnapshot {
  readonly state: WriterState;
  readonly queuedTransactions: number;
  readonly queuedBytes: number;
  readonly activeTransactionId: string | null;
  readonly activeAcceptedByteOffset: number;
}

interface WriterJob {
  readonly submission: WriterSubmission;
  readonly resolve: (receipt: WriterReceipt) => void;
  readonly recoveryBytes: Uint8Array | null;
  offset: number;
}

export class SerializedWriter {
  readonly #sink: WriterSink;
  readonly #limits: Readonly<WriterLimits>;
  readonly #queue: WriterJob[] = [];
  #queuedBytes = 0;
  #active: WriterJob | undefined;
  #state: WriterState = "idle";
  #pumpPromise: Promise<void> | null = null;
  #closePromise: Promise<WriterSnapshot> | null = null;

  constructor(sink: WriterSink, limits: Readonly<Partial<WriterLimits>> = {}) {
    this.#sink = sink;
    this.#limits = normalizeLimits(limits);
  }

  get limits(): Readonly<WriterLimits> {
    return this.#limits;
  }

  get snapshot(): WriterSnapshot {
    return Object.freeze({
      state: this.#state,
      queuedTransactions: this.#queue.length,
      queuedBytes: this.#queuedBytes,
      activeTransactionId: this.#active?.submission.transactionId ?? null,
      activeAcceptedByteOffset: this.#active?.offset ?? 0,
    });
  }

  submit(submission: WriterSubmission): Promise<WriterReceipt> {
    this.validateSubmission(submission);
    this.assertAcceptingWork();
    const recoveryLength = submission.recoveryBytes?.byteLength ?? 0;
    if (recoveryLength > this.#limits.maxTransactionBytes) {
      throw new WriterError(
        "SYTUI_WRITER_TRANSACTION_LIMIT",
        `at most ${this.#limits.maxTransactionBytes} recovery bytes`,
        `${recoveryLength} recovery bytes`,
        "use a bounded recovery sequence",
      );
    }
    const bytes = new Uint8Array(submission.bytes);
    const recoveryBytes =
      submission.recoveryBytes === undefined ? null : Uint8Array.from(submission.recoveryBytes);
    const queuedBytes = bytes.byteLength + recoveryLength;
    if (queuedBytes > this.#limits.maxTransactionBytes) {
      throw new WriterError(
        "SYTUI_WRITER_TRANSACTION_LIMIT",
        `at most ${this.#limits.maxTransactionBytes} transaction and recovery bytes`,
        `${queuedBytes} transaction and recovery bytes`,
        "reduce the transaction or recovery sequence",
      );
    }
    const normalized = Object.freeze({
      transactionId: submission.transactionId,
      bytes,
    });
    if (
      this.#queue.length >= this.#limits.maxQueuedTransactions ||
      this.#queuedBytes + queuedBytes > this.#limits.maxQueuedBytes
    ) {
      throw new WriterError(
        "SYTUI_WRITER_QUEUE_LIMIT",
        "a bounded writer queue",
        "writer queue capacity",
        "wait for accepted output or reduce the number of pending transactions",
      );
    }
    return new Promise<WriterReceipt>((resolve) => {
      this.#queue.push({
        submission: normalized,
        recoveryBytes,
        resolve,
        offset: 0,
      });
      this.#queuedBytes += queuedBytes;
      void this.pump();
    });
  }

  resume(): void {
    if (this.#state === "closed") {
      throw new WriterError(
        "SYTUI_WRITER_CLOSED",
        "an open writer",
        "closed writer",
        "create a new terminal session",
      );
    }
    if (this.#state === "failed") {
      throw new WriterError(
        "SYTUI_WRITER_FAILED",
        "a healthy writer",
        "failed writer",
        "close the failed session and create a new one",
      );
    }
    if (this.#state === "desynchronized") {
      throw new WriterError(
        "SYTUI_WRITER_DESYNCHRONIZED",
        "a recovery frame before ordinary output",
        "ordinary output while desynchronized",
        "call recover, then submit a complete frame",
      );
    }
    this.#state = "idle";
    void this.pump();
  }

  suspend(): void {
    if (this.#state === "closed") {
      throw new WriterError(
        "SYTUI_WRITER_CLOSED",
        "an open writer",
        "closed writer",
        "create a new terminal session",
      );
    }
    if (this.#state === "failed") {
      throw new WriterError(
        "SYTUI_WRITER_FAILED",
        "a healthy writer",
        "failed writer",
        "close the failed session and create a new one",
      );
    }
    this.#state = "suspended";
  }

  recover(): void {
    if (this.#state !== "desynchronized") {
      throw new WriterError(
        "SYTUI_WRITER_INVALID_RESULT",
        "a desynchronized writer",
        this.#state,
        "recover only after an uncertain accepted offset",
      );
    }
    this.#state = "idle";
  }

  async flush(): Promise<WriterSnapshot> {
    const pump = this.#pumpPromise;
    if (pump !== null) await pump;
    return this.snapshot;
  }

  close(): Promise<WriterSnapshot> {
    if (this.#closePromise !== null) return this.#closePromise;
    this.#state = "closed";
    const closePromise = Promise.resolve().then(() => this.closeSink());
    this.#closePromise = closePromise;
    this.rejectQueued(
      new WriterError(
        "SYTUI_WRITER_CLOSED",
        "an open writer",
        "writer closed before acceptance",
        "create a new terminal session",
      ),
    );
    return closePromise;
  }

  private async closeSink(): Promise<WriterSnapshot> {
    const pump = this.#pumpPromise;
    if (pump !== null) await pump;
    if (this.#active !== undefined) {
      await this.closeActiveSynchronizedOutput();
      this.resolveActive("failed", this.#active.offset, closedWriterError());
    }
    try {
      await this.#sink.close?.();
    } catch (cause: unknown) {
      throw new WriterError(
        "SYTUI_WRITER_SINK_FAILURE",
        "a successful sink close",
        cause instanceof Error ? cause.message : "unknown sink close failure",
        "discard the route and create a new terminal session",
      );
    }
    return this.snapshot;
  }

  private async pump(): Promise<void> {
    if (this.#pumpPromise !== null) return this.#pumpPromise;
    const run = this.runPump();
    this.#pumpPromise = run;
    try {
      await run;
    } finally {
      this.#pumpPromise = null;
      if (this.#state === "idle" && (this.#queue.length > 0 || this.#active !== undefined)) {
        void this.pump();
      }
    }
  }

  private async runPump(): Promise<void> {
    while (true) {
      if (this.#state === "suspended" || this.#state === "backpressure") return;
      if (
        this.#state === "closed" ||
        this.#state === "failed" ||
        this.#state === "desynchronized"
      ) {
        return;
      }
      const active = this.#active;
      const job = active ?? this.#queue.shift();
      if (job === undefined) return;
      if (active === undefined) this.#queuedBytes -= queuedJobBytes(job);
      this.#active = job;
      this.#state = "writing";
      while (job.offset < job.submission.bytes.byteLength) {
        if (this.isSuspended()) return;
        if (this.isClosed()) {
          await this.failActiveAfterLifecycleChange(closedWriterError());
          return;
        }
        let result: WriterWriteResult;
        try {
          result = await this.#sink.write(job.submission.bytes, job.offset);
        } catch (cause: unknown) {
          const error = new WriterError(
            "SYTUI_WRITER_SINK_FAILURE",
            "a successful writer result",
            cause instanceof Error ? cause.message : "unknown sink failure",
            "close the session and create a new terminal route",
          );
          if (this.isClosed() || this.isSuspended()) {
            await this.failActiveAfterLifecycleChange(error);
            return;
          }
          await this.fail(error);
          return;
        }
        let validated: WriterWriteResult | WriterError;
        try {
          validated = validateWriteResult(result, job.submission.bytes.byteLength - job.offset);
        } catch (cause: unknown) {
          const error = invalidWriteResultError(cause);
          if (this.isClosed() || this.isSuspended()) {
            await this.failActiveAfterLifecycleChange(error);
          } else {
            await this.fail(error);
          }
          return;
        }
        if (validated instanceof WriterError) {
          if (this.isClosed() || this.isSuspended()) {
            await this.failActiveAfterLifecycleChange(validated);
            return;
          }
          await this.fail(validated);
          return;
        }
        job.offset += validated.acceptedBytes;
        if (this.isClosed()) {
          await this.failActiveAfterLifecycleChange(closedWriterError());
          return;
        }
        if (this.isSuspended() && validated.status === "uncertain") {
          await this.failActiveAfterLifecycleChange(
            new WriterError(
              "SYTUI_WRITER_DESYNCHRONIZED",
              "a known accepted offset",
              "uncertain writer progress while suspended",
              "close the suspended session and create a new terminal route",
            ),
          );
          return;
        }
        if (validated.status === "uncertain") {
          await this.closeActiveSynchronizedOutput();
          this.#state = "desynchronized";
          this.resolveActive(
            "desynchronized",
            job.offset,
            new WriterError(
              "SYTUI_WRITER_DESYNCHRONIZED",
              "a known accepted offset",
              "uncertain writer progress",
              "discard queued diffs and submit a complete recovery frame",
            ),
          );
          this.rejectQueued(
            new WriterError(
              "SYTUI_WRITER_DESYNCHRONIZED",
              "a known accepted offset",
              "uncertain writer progress",
              "discard queued diffs and submit a complete recovery frame",
            ),
          );
          return;
        }
        if (validated.status === "blocked") {
          if (this.isSuspended()) return;
          this.#state = "backpressure";
          return;
        }
        if (this.isSuspended()) {
          if (job.offset >= job.submission.bytes.byteLength) {
            this.resolveActive("completed", job.offset, null);
          }
          return;
        }
      }
      this.#state = "idle";
      this.resolveActive("completed", job.offset, null);
    }
  }

  private validateSubmission(submission: WriterSubmission): void {
    if (submission.transactionId.length === 0 || submission.transactionId.length > 128) {
      throw new WriterError(
        "SYTUI_WRITER_INVALID_RESULT",
        "a bounded transaction ID",
        "invalid transaction ID",
        "provide a non-empty transaction ID of at most 128 characters",
      );
    }
    if (submission.bytes.byteLength > this.#limits.maxTransactionBytes) {
      throw new WriterError(
        "SYTUI_WRITER_TRANSACTION_LIMIT",
        `at most ${this.#limits.maxTransactionBytes} bytes`,
        `${submission.bytes.byteLength} bytes`,
        "split output at a transaction boundary",
      );
    }
  }

  private assertAcceptingWork(): void {
    if (this.#state === "closed") {
      throw new WriterError(
        "SYTUI_WRITER_CLOSED",
        "an open writer",
        "closed writer",
        "create a new terminal session",
      );
    }
    if (this.#state === "failed") {
      throw new WriterError(
        "SYTUI_WRITER_FAILED",
        "a healthy writer",
        "failed writer",
        "close the failed session and create a new one",
      );
    }
    if (this.#state === "desynchronized") {
      throw new WriterError(
        "SYTUI_WRITER_DESYNCHRONIZED",
        "a complete recovery frame",
        "ordinary output while desynchronized",
        "call recover before submitting a complete frame",
      );
    }
    if (this.#state === "suspended") {
      throw new WriterError(
        "SYTUI_WRITER_SUSPENDED",
        "resumed writer",
        "output while suspended",
        "resume the terminal session before submitting output",
      );
    }
  }

  private resolveActive(outcome: WriterOutcome, offset: number, error: WriterError | null): void {
    const job = this.#active;
    if (job === undefined) return;
    this.#active = undefined;
    job.resolve(
      Object.freeze({
        transactionId: job.submission.transactionId,
        outcome,
        acceptedByteOffset: offset,
        writerState: this.#state,
        error,
      }),
    );
  }

  private rejectQueued(error: WriterError): void {
    while (this.#queue.length > 0) {
      const job = this.#queue.shift();
      if (job === undefined) continue;
      this.#queuedBytes -= queuedJobBytes(job);
      job.resolve(
        Object.freeze({
          transactionId: job.submission.transactionId,
          outcome: "failed",
          acceptedByteOffset: 0,
          writerState: this.#state,
          error,
        }),
      );
    }
  }

  private async fail(error: WriterError): Promise<void> {
    this.#state = "failed";
    await this.closeActiveSynchronizedOutput();
    this.resolveActive("failed", this.#active?.offset ?? 0, error);
    this.rejectQueued(error);
  }

  private async failActiveAfterLifecycleChange(error: WriterError): Promise<void> {
    const offset = this.#active?.offset ?? 0;
    await this.closeActiveSynchronizedOutput();
    this.resolveActive("failed", offset, error);
    this.rejectQueued(error);
  }

  private async closeActiveSynchronizedOutput(): Promise<void> {
    const active = this.#active;
    if (
      active === undefined ||
      active.recoveryBytes === null ||
      active.recoveryBytes === undefined ||
      active.offset === 0
    ) {
      return;
    }
    const recoveryBytes = active.recoveryBytes;
    let offset = 0;
    while (offset < recoveryBytes.byteLength) {
      let result: WriterWriteResult;
      try {
        result = await this.#sink.write(recoveryBytes, offset);
      } catch (cause: unknown) {
        void cause;
        return;
      }
      const validated = validateWriteResult(result, recoveryBytes.byteLength - offset);
      if (validated instanceof WriterError || validated.status !== "accepted") return;
      offset += validated.acceptedBytes;
    }
  }

  private isSuspended(): boolean {
    return this.#state === "suspended";
  }

  private isClosed(): boolean {
    return this.#state === "closed";
  }
}

function queuedJobBytes(job: WriterJob): number {
  return job.submission.bytes.byteLength + (job.recoveryBytes?.byteLength ?? 0);
}

function closedWriterError(): WriterError {
  return new WriterError(
    "SYTUI_WRITER_CLOSED",
    "an open writer",
    "writer closed before transaction completion",
    "create a new terminal session",
  );
}

function normalizeLimits(overrides: Readonly<Partial<WriterLimits>>): Readonly<WriterLimits> {
  const limits: MutableWriterLimits = { ...DEFAULT_WRITER_LIMITS };
  for (const key of ["maxTransactionBytes", "maxQueuedTransactions", "maxQueuedBytes"] as const) {
    const value = overrides[key];
    if (value !== undefined) limits[key] = value;
  }
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new WriterError(
        "SYTUI_WRITER_INVALID_RESULT",
        "positive safe writer limits",
        `${key}=${value}`,
        "configure positive safe integer writer limits",
      );
    }
  }
  if (
    limits.maxTransactionBytes > MAX_SAFE_QUEUE_BYTES ||
    limits.maxQueuedBytes > MAX_SAFE_QUEUE_BYTES
  ) {
    throw new WriterError(
      "SYTUI_WRITER_TRANSACTION_LIMIT",
      `at most ${MAX_SAFE_QUEUE_BYTES} bytes`,
      "writer safety ceiling",
      "lower the writer byte limits",
    );
  }
  if (limits.maxTransactionBytes > limits.maxQueuedBytes) {
    throw new WriterError(
      "SYTUI_WRITER_QUEUE_LIMIT",
      "transaction capacity no larger than queue capacity",
      "transaction limit exceeds queue limit",
      "raise maxQueuedBytes or lower maxTransactionBytes",
    );
  }
  return Object.freeze(limits);
}

type MutableWriterLimits = {
  -readonly [Key in keyof WriterLimits]: WriterLimits[Key];
};

function validateWriteResult(
  result: WriterWriteResult,
  remainingBytes: number,
): WriterWriteResult | WriterError {
  if (!Number.isSafeInteger(result.acceptedBytes) || result.acceptedBytes < 0) {
    return new WriterError(
      "SYTUI_WRITER_INVALID_RESULT",
      "a non-negative accepted byte count",
      `${result.acceptedBytes}`,
      "repair the writer sink result",
    );
  }
  if (
    result.status !== "accepted" &&
    result.status !== "blocked" &&
    result.status !== "uncertain"
  ) {
    return new WriterError(
      "SYTUI_WRITER_INVALID_RESULT",
      "accepted, blocked, or uncertain writer status",
      String(result.status),
      "return a normalized writer result",
    );
  }
  if (result.acceptedBytes > remainingBytes) {
    return new WriterError(
      "SYTUI_WRITER_INVALID_RESULT",
      `at most ${remainingBytes} accepted bytes`,
      `${result.acceptedBytes} accepted bytes`,
      "return only bytes accepted from the supplied remainder",
    );
  }
  if (result.status === "accepted" && result.acceptedBytes === 0 && remainingBytes > 0) {
    return new WriterError(
      "SYTUI_WRITER_INVALID_RESULT",
      "positive progress, blocked, or uncertain status",
      "accepted zero bytes",
      "report blocked when the sink applies backpressure",
    );
  }
  if (result.status === "blocked" && result.acceptedBytes !== 0) {
    return new WriterError(
      "SYTUI_WRITER_INVALID_RESULT",
      "zero accepted bytes for blocked status",
      `${result.acceptedBytes} accepted bytes while blocked`,
      "return accepted status before reporting backpressure",
    );
  }
  return result;
}

function invalidWriteResultError(cause: unknown): WriterError {
  return new WriterError(
    "SYTUI_WRITER_INVALID_RESULT",
    "a normalized writer result",
    cause instanceof Error
      ? `writer result validation failed: ${cause.message}`
      : "invalid writer result",
    "return an accepted, blocked, or uncertain writer result",
  );
}
