import {
  type MemoryCloseReceipt,
  type MemoryHostOperation,
  type MemoryHostOptions,
  type MemoryHostPhase,
  type MemoryHostResult,
  type MemoryHostState,
  type MemoryRecoveryState,
  type MemoryRecoveryReceipt,
  type MemoryRenderReceipt,
  type MemoryResizeReceipt,
  type MemorySceneCommit,
  type MemoryTransactionTrace,
  type MemoryViewport,
  type FaultingWriterOptions,
  type MemoryTerminalOptions,
} from "./memory-host-types.ts";
import { FaultingWriter } from "./faulting-writer.ts";
import { memoryFailure, memorySuccess, validateViewport } from "./memory-host-support.ts";
import { MemoryTerminal } from "./memory-terminal.ts";
import { SemanticHost } from "./semantic-host.ts";

export * from "./memory-host-types.ts";
export { FaultingWriter, MemoryTerminal };

interface PendingMemoryTransaction {
  readonly id: string;
  readonly targetRevision: bigint;
  readonly bytes: Uint8Array;
  readonly recovery: boolean;
  readonly replaceSurface: boolean;
  acceptedByteOffset: number;
}

export class MemoryHost {
  readonly #semantic: SemanticHost;
  readonly #terminal: MemoryTerminal;
  readonly #writer: FaultingWriter;
  #phase: MemoryHostPhase = "new";
  #routeGeneration = 0n;
  #resizeEpoch = 0n;
  #baselineRevision: bigint | null = null;
  #pending: PendingMemoryTransaction | null = null;
  #nextTransactionId = 1n;
  #recoveryState: MemoryRecoveryState = "none";
  #closeReason: MemoryCloseReceipt["reason"] | null = null;

  constructor(sessionGeneration: bigint, options: MemoryHostOptions = {}) {
    this.#semantic = new SemanticHost(sessionGeneration);
    this.#terminal = options.terminal ?? new MemoryTerminal({ viewport: options.viewport });
    this.#writer = new FaultingWriter(this.#terminal, options.faults);
  }

  get state(): MemoryHostState {
    return this.#snapshot();
  }

  get terminal(): MemoryTerminal {
    return this.#terminal;
  }

  get writer(): FaultingWriter {
    return this.#writer;
  }

  open(): MemoryHostResult<MemoryHostState> {
    if (this.#phase === "closed" || this.#phase === "closing") {
      return memoryFailure(
        "SYTUI_HOST_CLOSED",
        "host-failure",
        "host.open",
        "a host that has not been closed",
        "closed host",
        "create a new host for a new session generation",
        "rejected",
      );
    }
    if (this.#phase === "desynchronized" || this.#phase === "recovering") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "terminal-desynchronized",
        "host.open",
        "a recoverable host state",
        this.#phase,
        "recover the existing host before opening it again",
        "desynchronized",
      );
    }
    this.#phase = this.#phase === "new" ? "opening" : this.#phase;
    this.#phase = "active";
    return memorySuccess(this.#snapshot());
  }

  replaceScene(candidate: unknown): MemoryHostResult<MemorySceneCommit> {
    const ready = this.#requireActive("host.replace-scene");
    if (!ready.ok) return ready;
    if (this.#pending !== null) {
      return memoryFailure(
        "SYTUI_HOST_TRANSACTION_PENDING",
        "host-failure",
        "host.replace-scene",
        "no encoded transaction awaiting writer completion",
        "pending transaction",
        "drain or recover the current transaction before replacing the scene",
        "failed",
      );
    }
    const admitted = this.#semantic.replaceScene(candidate);
    if (!admitted.ok) return admitted;
    const pending: PendingMemoryTransaction = {
      id: this.#nextTransactionId.toString(),
      targetRevision: admitted.value.revision,
      bytes: new TextEncoder().encode(admitted.value.canonicalJson),
      recovery: false,
      replaceSurface: this.#baselineRevision !== null,
      acceptedByteOffset: 0,
    };
    this.#nextTransactionId += 1n;
    this.#pending = pending;
    this.#recoveryState = "none";
    return memorySuccess({
      committed: admitted.value,
      transaction: this.#transactionTrace("pending"),
      state: this.#snapshot(),
    });
  }

  render(): MemoryHostResult<MemoryRenderReceipt> {
    const ready = this.#requireRenderable("host.render");
    if (!ready.ok) return ready;
    if (this.#pending === null) {
      const committed = this.#semantic.state.committed;
      if (committed === null) {
        return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
      }
      if (this.#baselineRevision === committed.revision) {
        return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
      }
      this.#pending = this.#makePending(
        committed.revision,
        committed.canonicalJson,
        false,
        this.#baselineRevision !== null,
      );
    }
    return this.#drivePending();
  }

  drain(): MemoryHostResult<MemoryRenderReceipt> {
    const ready = this.#requireRenderable("writer.drain");
    if (!ready.ok) return ready;
    const drained = this.#writer.drain();
    if (!drained.ok) return drained;
    if (this.#pending === null) {
      return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
    }
    return this.#drivePending();
  }

  resize(viewport: MemoryViewport): MemoryHostResult<MemoryResizeReceipt> {
    const ready = this.#requireRenderable("host.resize");
    if (!ready.ok) return ready;
    const checked = validateViewport(viewport);
    if (!checked.ok) return checked;
    const hadProgress = this.#pending !== null && this.#pending.acceptedByteOffset > 0;
    this.#pending = null;
    this.#writer.reset();
    this.#baselineRevision = null;
    this.#resizeEpoch += 1n;
    this.#terminal.resize(checked.value);
    if (hadProgress) {
      this.#phase = "desynchronized";
      this.#recoveryState = "full-frame-required";
      return memoryFailure(
        "SYTUI_HOST_RESIZE_DURING_WRITE",
        "terminal-desynchronized",
        "host.resize",
        "resize only before output begins or after a completed transaction",
        "resize after accepted output bytes",
        "recover with a complete frame at the new viewport",
        "desynchronized",
      );
    }
    return memorySuccess({
      viewport: checked.value,
      resizeEpoch: this.#resizeEpoch.toString(),
      baselineInvalidated: true,
      state: this.#snapshot(),
    });
  }

  recover(): MemoryHostResult<MemoryRecoveryReceipt> {
    if (this.#phase !== "desynchronized") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "host-failure",
        "host.recover",
        "a desynchronized host",
        this.#phase,
        "recover only after a writer or route failure marks the host desynchronized",
        "rejected",
      );
    }
    const committed = this.#semantic.state.committed;
    if (committed === null) {
      return memoryFailure(
        "SYTUI_HOST_NO_SCENE",
        "host-failure",
        "host.recover",
        "a committed scene to repaint",
        "no committed scene",
        "admit a complete scene before recovery",
        "failed",
      );
    }
    this.#phase = "recovering";
    this.#recoveryState = "reconciling";
    this.#baselineRevision = null;
    this.#terminal.clear();
    this.#writer.reset();
    this.#pending = this.#makePending(committed.revision, committed.canonicalJson, true, false);
    const rendered = this.#drivePending();
    if (!rendered.ok) return rendered;
    return memorySuccess({
      status: rendered.value.status === "completed" ? "completed" : "pending",
      state: rendered.value.state,
    });
  }

  close(reason: MemoryCloseReceipt["reason"] = "normal"): MemoryHostResult<MemoryCloseReceipt> {
    if (this.#phase === "closed") {
      return memorySuccess({
        alreadyClosed: true,
        reason: this.#closeReason ?? reason,
        state: this.#snapshot(),
      });
    }
    this.#phase = "closing";
    this.#pending = null;
    this.#writer.reset();
    this.#terminal.clear();
    this.#baselineRevision = null;
    this.#recoveryState = "none";
    this.#closeReason = reason;
    this.#phase = "closed";
    return memorySuccess({ alreadyClosed: false, reason, state: this.#snapshot() });
  }

  #makePending(
    revision: bigint,
    canonicalJson: string,
    recovery: boolean,
    replaceSurface: boolean,
  ): PendingMemoryTransaction {
    const pending: PendingMemoryTransaction = {
      id: this.#nextTransactionId.toString(),
      targetRevision: revision,
      bytes: new TextEncoder().encode(canonicalJson),
      recovery,
      replaceSurface,
      acceptedByteOffset: 0,
    };
    this.#nextTransactionId += 1n;
    return pending;
  }

  #drivePending(): MemoryHostResult<MemoryRenderReceipt> {
    const pending = this.#pending;
    if (pending === null) {
      return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
    }
    while (this.#pending !== null) {
      const current = this.#pending;
      const written = this.#writer.write(
        current.bytes,
        current.acceptedByteOffset,
        current.replaceSurface,
      );
      if (!written.ok) {
        const hadProgress = current.acceptedByteOffset > 0;
        this.#phase = hadProgress || current.recovery ? "desynchronized" : "active";
        if (hadProgress || current.recovery) {
          this.#baselineRevision = null;
          this.#recoveryState = "full-frame-required";
        }
        this.#pending = null;
        this.#writer.reset();
        return written;
      }
      current.acceptedByteOffset = written.value.nextOffset;
      if (written.value.status === "progress") continue;
      if (written.value.status === "backpressured") {
        this.#phase = current.recovery ? "recovering" : "active";
        return memorySuccess({
          status: "pending",
          transaction: this.#transactionTrace("pending"),
          state: this.#snapshot(),
        });
      }
      if (written.value.status === "failed" || written.value.status === "cancelled") {
        const hadProgress = current.acceptedByteOffset > 0;
        this.#pending = null;
        this.#writer.reset();
        if (hadProgress || current.recovery) this.#baselineRevision = null;
        this.#recoveryState = hadProgress ? "full-frame-required" : "none";
        this.#phase = hadProgress || current.recovery ? "desynchronized" : "active";
        return memoryFailure(
          written.value.status === "cancelled"
            ? "SYTUI_WRITER_CANCELLED"
            : hadProgress
              ? "SYTUI_WRITER_DESYNCHRONIZED"
              : "SYTUI_WRITER_FAILED",
          written.value.status === "cancelled"
            ? "cancelled"
            : hadProgress
              ? "terminal-desynchronized"
              : "host-failure",
          "host.render",
          hadProgress ? "a complete transaction or an explicit recovery" : "a writable transaction",
          `${written.value.status} at offset ${written.value.offset}`,
          hadProgress
            ? "call recover and repaint the complete committed scene"
            : "retry the transaction or close the host",
          hadProgress
            ? "desynchronized"
            : written.value.status === "cancelled"
              ? "cancelled"
              : "failed",
        );
      }
      const completedTransaction = this.#transactionTrace("completed");
      this.#pending = null;
      this.#baselineRevision = current.targetRevision;
      this.#recoveryState = current.recovery ? "restored" : "none";
      this.#phase = "active";
      return memorySuccess({
        status: "completed",
        transaction: completedTransaction,
        state: this.#snapshot(),
      });
    }
    return memorySuccess({ status: "idle", transaction: null, state: this.#snapshot() });
  }

  #requireActive(operation: MemoryHostOperation): MemoryHostResult<null> {
    if (this.#phase === "new" || this.#phase === "opening") {
      return memoryFailure(
        "SYTUI_HOST_NOT_OPEN",
        "host-failure",
        operation,
        "an active host session",
        this.#phase,
        "call open before using the session",
        "rejected",
      );
    }
    if (this.#phase === "closed" || this.#phase === "closing") {
      return memoryFailure(
        "SYTUI_HOST_CLOSED",
        "host-failure",
        operation,
        "an active host session",
        "closed host",
        "create a new host for a new session generation",
        "rejected",
      );
    }
    if (this.#phase === "desynchronized" || this.#phase === "recovering") {
      return memoryFailure(
        "SYTUI_HOST_RECOVERY_REQUIRED",
        "terminal-desynchronized",
        operation,
        "an active synchronized host",
        this.#phase,
        "recover the complete committed scene before admitting new work",
        "desynchronized",
      );
    }
    return memorySuccess(null);
  }

  #requireRenderable(operation: MemoryHostOperation): MemoryHostResult<null> {
    if (this.#phase === "recovering") return memorySuccess(null);
    return this.#requireActive(operation);
  }

  #transactionTrace(outcome: MemoryTransactionTrace["outcome"]): MemoryTransactionTrace {
    const pending = this.#pending;
    if (pending === null) {
      return Object.freeze({
        transactionId: "0",
        targetRevision: this.#baselineRevision?.toString() ?? "0",
        totalBytes: 0,
        acceptedByteOffset: 0,
        writerState: this.#writer.snapshot().state,
        recoveryState: this.#recoveryState,
        outcome,
        backpressured: false,
      });
    }
    return Object.freeze({
      transactionId: pending.id,
      targetRevision: pending.targetRevision.toString(),
      totalBytes: pending.bytes.byteLength,
      acceptedByteOffset: pending.acceptedByteOffset,
      writerState: this.#writer.snapshot().state,
      recoveryState: this.#recoveryState,
      outcome,
      backpressured: this.#writer.snapshot().waitingForDrain,
    });
  }

  #snapshot(): MemoryHostState {
    const semantic = this.#semantic.state;
    return Object.freeze({
      phase: this.#phase,
      sessionGeneration: semantic.sessionGeneration.toString(),
      routeGeneration: this.#routeGeneration.toString(),
      resizeEpoch: this.#resizeEpoch.toString(),
      viewport: this.#terminal.viewport,
      committed: semantic.committed,
      committedRevision: semantic.committedRevision?.toString() ?? null,
      invalidationEpoch: semantic.invalidationEpoch.toString(),
      baselineRevision: this.#baselineRevision?.toString() ?? null,
      pendingTransaction: this.#pending === null ? null : this.#transactionTrace("pending"),
      writer: this.#writer.snapshot(),
      terminal: this.#terminal.snapshot(),
      recoveryState: this.#recoveryState,
      closeReason: this.#closeReason,
    });
  }
}

export function createMemoryHost(
  sessionGeneration: bigint,
  options: MemoryHostOptions = {},
): MemoryHost {
  return new MemoryHost(sessionGeneration, options);
}

export function createMemoryTerminal(options: MemoryTerminalOptions = {}): MemoryTerminal {
  return new MemoryTerminal(options);
}

export function createFaultingWriter(options: FaultingWriterOptions = {}): FaultingWriter {
  return new FaultingWriter(options.terminal ?? new MemoryTerminal(), options.faults);
}
