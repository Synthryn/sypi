import type { ContractError, SYTUI_CORE_REVISION, redactedCauseMetadata } from "@sytui/spec";

import type { MemoryTerminal } from "./memory-terminal.ts";
import type { CommittedScene } from "./semantic-host.ts";

export type MemoryHostPhase =
  | "new"
  | "opening"
  | "active"
  | "closing"
  | "closed"
  | "desynchronized"
  | "recovering";

export type MemoryWriterState = "idle" | "writing" | "writerAccepted" | "failed" | "desynchronized";

export type MemoryRecoveryState = "none" | "full-frame-required" | "reconciling" | "restored";

export interface MemoryViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface MemoryTerminalOptions {
  readonly viewport?: MemoryViewport;
  readonly maxBytes?: number;
}

export interface MemoryTerminalSnapshot {
  readonly viewport: MemoryViewport;
  readonly maxBytes: number;
  readonly bytes: readonly number[];
  readonly text: string;
}

export type WriterFault =
  | Readonly<{
      readonly kind: "short-write";
      readonly offset: number;
      readonly acceptedBytes: number;
    }>
  | Readonly<{ readonly kind: "backpressure"; readonly offset: number }>
  | Readonly<{ readonly kind: "failure"; readonly offset: number }>
  | Readonly<{ readonly kind: "cancelled"; readonly offset: number }>;

export interface FaultingWriterOptions {
  readonly terminal?: MemoryTerminal;
  readonly faults?: readonly WriterFault[];
}

export type WriterWriteStatus = "progress" | "completed" | "backpressured" | "failed" | "cancelled";

export interface WriterTraceEntry {
  readonly offset: number;
  readonly acceptedBytes: number;
  readonly status: WriterWriteStatus;
  readonly fault: WriterFault["kind"] | null;
}

export interface FaultingWriterSnapshot {
  readonly state: MemoryWriterState;
  readonly transactionByteLength: number;
  readonly acceptedByteOffset: number;
  readonly waitingForDrain: boolean;
  readonly trace: readonly WriterTraceEntry[];
}

export interface WriterWriteReceipt {
  readonly status: WriterWriteStatus;
  readonly offset: number;
  readonly acceptedBytes: number;
  readonly nextOffset: number;
  readonly totalBytes: number;
  readonly fault: WriterFault["kind"] | null;
}

export interface WriterDrainReceipt {
  readonly drained: boolean;
  readonly state: MemoryWriterState;
}

export type MemoryHostErrorCode =
  | "SYTUI_HOST_NOT_OPEN"
  | "SYTUI_HOST_CLOSED"
  | "SYTUI_HOST_TRANSACTION_PENDING"
  | "SYTUI_HOST_INVALID_VIEWPORT"
  | "SYTUI_HOST_RESIZE_DURING_WRITE"
  | "SYTUI_HOST_RECOVERY_REQUIRED"
  | "SYTUI_HOST_NO_SCENE"
  | "SYTUI_WRITER_OFFSET_INVALID"
  | "SYTUI_WRITER_OFFSET_MISMATCH"
  | "SYTUI_WRITER_TRANSACTION_MISMATCH"
  | "SYTUI_WRITER_DRAIN_REQUIRED"
  | "SYTUI_WRITER_FAILED"
  | "SYTUI_WRITER_CANCELLED"
  | "SYTUI_WRITER_DESYNCHRONIZED"
  | "SYTUI_MEMORY_LIMIT_EXCEEDED";

export type MemoryHostErrorClass =
  | "cancelled"
  | "host-failure"
  | "invalid-input"
  | "terminal-desynchronized";

export type MemoryHostOperation =
  | "host.open"
  | "host.replace-scene"
  | "host.render"
  | "host.resize"
  | "host.recover"
  | "host.close"
  | "writer.write"
  | "writer.drain";

export interface MemoryHostError {
  readonly code: MemoryHostErrorCode;
  readonly class: MemoryHostErrorClass;
  readonly operation: MemoryHostOperation;
  readonly severity: "error";
  readonly retryability: "after-correction" | "bounded" | "never";
  readonly terminalOutcome: "cancelled" | "desynchronized" | "failed" | "rejected";
  readonly contractId: "sytui.core" | null;
  readonly contractRevision: typeof SYTUI_CORE_REVISION | null;
  readonly instanceId: string | null;
  readonly generation: string | null;
  readonly correlationId: string | null;
  readonly traceId: string | null;
  readonly cause: ReturnType<typeof redactedCauseMetadata> | null;
  readonly redacted: true;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

export type MemoryHostErrorUnion = ContractError | MemoryHostError;

export type MemoryHostResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: MemoryHostErrorUnion }>;

export interface MemoryTransactionTrace {
  readonly transactionId: string;
  readonly targetRevision: string;
  readonly totalBytes: number;
  readonly acceptedByteOffset: number;
  readonly writerState: MemoryWriterState;
  readonly recoveryState: MemoryRecoveryState;
  readonly outcome: "pending" | "completed" | "failed" | "cancelled";
  readonly backpressured: boolean;
}

export interface MemoryRenderReceipt {
  readonly status: "idle" | "pending" | "completed";
  readonly transaction: MemoryTransactionTrace | null;
  readonly state: MemoryHostState;
}

export interface MemorySceneCommit {
  readonly committed: CommittedScene;
  readonly transaction: MemoryTransactionTrace;
  readonly state: MemoryHostState;
}

export interface MemoryResizeReceipt {
  readonly viewport: MemoryViewport;
  readonly resizeEpoch: string;
  readonly baselineInvalidated: true;
  readonly state: MemoryHostState;
}

export interface MemoryRecoveryReceipt {
  readonly status: "pending" | "completed";
  readonly state: MemoryHostState;
}

export interface MemoryCloseReceipt {
  readonly alreadyClosed: boolean;
  readonly reason: "cancelled" | "failure" | "normal";
  readonly state: MemoryHostState;
}

export interface MemoryHostState {
  readonly phase: MemoryHostPhase;
  readonly sessionGeneration: string;
  readonly routeGeneration: string;
  readonly resizeEpoch: string;
  readonly viewport: MemoryViewport;
  readonly committed: CommittedScene | null;
  readonly committedRevision: string | null;
  readonly invalidationEpoch: string;
  readonly baselineRevision: string | null;
  readonly pendingTransaction: MemoryTransactionTrace | null;
  readonly writer: FaultingWriterSnapshot;
  readonly terminal: MemoryTerminalSnapshot;
  readonly recoveryState: MemoryRecoveryState;
  readonly closeReason: "cancelled" | "failure" | "normal" | null;
}

export interface MemoryHostOptions {
  readonly viewport?: MemoryViewport;
  readonly terminal?: MemoryTerminal;
  readonly faults?: readonly WriterFault[];
}
