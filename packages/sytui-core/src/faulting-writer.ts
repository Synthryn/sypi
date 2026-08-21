import {
  type FaultingWriterSnapshot,
  type MemoryHostResult,
  type MemoryWriterState,
  type WriterDrainReceipt,
  type WriterFault,
  type WriterTraceEntry,
  type WriterWriteReceipt,
  type WriterWriteStatus,
} from "./memory-host-types.ts";
import {
  memoryFailure,
  memorySuccess,
  normalizeWriterFaultsOrThrow,
  sameBytes,
} from "./memory-host-support.ts";
import type { MemoryTerminal } from "./memory-terminal.ts";

export class FaultingWriter {
  readonly #terminal: MemoryTerminal;
  readonly #faults: readonly WriterFault[];
  readonly #consumedFaults = new Set<number>();
  readonly #trace: WriterTraceEntry[] = [];
  #transaction: Uint8Array | null = null;
  #acceptedByteOffset = 0;
  #state: MemoryWriterState = "idle";
  #waitingForDrain = false;
  #surfaceReplaced = false;

  constructor(terminal: MemoryTerminal, faults: readonly WriterFault[] = []) {
    this.#terminal = terminal;
    this.#faults = normalizeWriterFaultsOrThrow(faults);
  }

  get terminal(): MemoryTerminal {
    return this.#terminal;
  }

  write(
    bytes: Uint8Array,
    offset: number,
    replaceSurface = false,
  ): MemoryHostResult<WriterWriteReceipt> {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.byteLength) {
      return memoryFailure(
        "SYTUI_WRITER_OFFSET_INVALID",
        "invalid-input",
        "writer.write",
        "an offset within the transaction byte length",
        `offset ${String(offset)}`,
        "resume the transaction at its accepted byte offset",
        "rejected",
      );
    }
    if (this.#waitingForDrain) {
      return memoryFailure(
        "SYTUI_WRITER_DRAIN_REQUIRED",
        "host-failure",
        "writer.write",
        "drain before the next write",
        "write attempted while backpressured",
        "call drain and resume at the exact accepted byte offset",
        "failed",
      );
    }
    const transaction = this.#ensureTransaction(bytes, offset);
    if (!transaction.ok) return transaction;
    if (offset !== this.#acceptedByteOffset) {
      return memoryFailure(
        "SYTUI_WRITER_OFFSET_MISMATCH",
        "invalid-input",
        "writer.write",
        `offset ${this.#acceptedByteOffset}`,
        `offset ${offset}`,
        "resume the transaction at the exact accepted byte offset",
        "rejected",
      );
    }
    if (offset === bytes.byteLength) {
      this.#state = "writerAccepted";
      return memorySuccess(this.record(offset, 0, "completed", null, bytes.byteLength));
    }

    const faultIndex = this.#faults.findIndex(
      (fault, index) => fault.offset === offset && !this.#consumedFaults.has(index),
    );
    const fault = faultIndex === -1 ? null : this.#faults[faultIndex];
    if (fault !== null) this.#consumedFaults.add(faultIndex);
    if (fault?.kind === "backpressure") {
      this.#state = "writing";
      this.#waitingForDrain = true;
      return memorySuccess(this.record(offset, 0, "backpressured", fault.kind, bytes.byteLength));
    }
    if (fault?.kind === "failure") {
      this.#state = "failed";
      return memorySuccess(this.record(offset, 0, "failed", fault.kind, bytes.byteLength));
    }
    if (fault?.kind === "cancelled") {
      this.#state = "failed";
      return memorySuccess(this.record(offset, 0, "cancelled", fault.kind, bytes.byteLength));
    }

    const remaining = bytes.byteLength - offset;
    const accepted =
      fault?.kind === "short-write" ? Math.min(fault.acceptedBytes, remaining) : remaining;
    const chunk = bytes.slice(offset, offset + accepted);
    const shouldReplaceSurface = replaceSurface && !this.#surfaceReplaced;
    const appended = shouldReplaceSurface
      ? this.#terminal.replace(chunk)
      : this.#terminal.append(chunk);
    if (!appended.ok) {
      this.#state = "failed";
      return appended;
    }
    if (shouldReplaceSurface) this.#surfaceReplaced = true;
    this.#acceptedByteOffset += accepted;
    const status: WriterWriteStatus =
      this.#acceptedByteOffset === bytes.byteLength ? "completed" : "progress";
    this.#state = status === "completed" ? "writerAccepted" : "writing";
    return memorySuccess(
      this.record(offset, accepted, status, fault?.kind ?? null, bytes.byteLength),
    );
  }

  drain(): MemoryHostResult<WriterDrainReceipt> {
    if (!this.#waitingForDrain) {
      return memorySuccess({ drained: false, state: this.#state });
    }
    this.#waitingForDrain = false;
    this.#state = "writing";
    return memorySuccess({ drained: true, state: this.#state });
  }

  reset(): void {
    this.#transaction = null;
    this.#acceptedByteOffset = 0;
    this.#state = "idle";
    this.#waitingForDrain = false;
    this.#surfaceReplaced = false;
  }

  snapshot(): FaultingWriterSnapshot {
    return Object.freeze({
      state: this.#state,
      transactionByteLength: this.#transaction?.byteLength ?? 0,
      acceptedByteOffset: this.#acceptedByteOffset,
      waitingForDrain: this.#waitingForDrain,
      trace: Object.freeze(this.#trace.map((entry) => Object.freeze({ ...entry }))),
    });
  }

  #ensureTransaction(bytes: Uint8Array, offset: number): MemoryHostResult<null> {
    if (this.#transaction === null) {
      this.#transaction = Uint8Array.from(bytes);
      this.#surfaceReplaced = false;
      return memorySuccess(null);
    }
    if (offset === 0 && this.#state === "writerAccepted") {
      this.#transaction = Uint8Array.from(bytes);
      this.#acceptedByteOffset = 0;
      this.#state = "writing";
      this.#surfaceReplaced = false;
      return memorySuccess(null);
    }
    if (!sameBytes(this.#transaction, bytes)) {
      return memoryFailure(
        "SYTUI_WRITER_TRANSACTION_MISMATCH",
        "invalid-input",
        "writer.write",
        "the original transaction bytes",
        "different transaction bytes",
        "finish or reset the current transaction before writing new bytes",
        "rejected",
      );
    }
    return memorySuccess(null);
  }

  record(
    offset: number,
    acceptedBytes: number,
    status: WriterWriteStatus,
    fault: WriterFault["kind"] | null,
    totalBytes: number,
  ): WriterWriteReceipt {
    if (this.#trace.length < 256) {
      this.#trace.push(Object.freeze({ offset, acceptedBytes, status, fault }));
    }
    return Object.freeze({
      status,
      offset,
      acceptedBytes,
      nextOffset: this.#acceptedByteOffset,
      totalBytes,
      fault,
    });
  }
}
