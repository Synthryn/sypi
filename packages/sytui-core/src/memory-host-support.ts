import { SYTUI_CORE_REVISION, type redactedCauseMetadata } from "@sytui/spec";

import {
  type MemoryHostError,
  type MemoryHostErrorClass,
  type MemoryHostErrorCode,
  type MemoryHostOperation,
  type MemoryHostResult,
  type MemoryViewport,
  type WriterFault,
} from "./memory-host-types.ts";

export function memorySuccess<Value>(value: Value): MemoryHostResult<Value> {
  return Object.freeze({ ok: true, value });
}

export function memoryFailure(
  code: MemoryHostErrorCode,
  errorClass: MemoryHostErrorClass,
  operation: MemoryHostOperation,
  expected: string,
  received: string,
  remedy: string,
  terminalOutcome: MemoryHostError["terminalOutcome"],
  cause: ReturnType<typeof redactedCauseMetadata> | null = null,
): MemoryHostResult<never> {
  const error: MemoryHostError = Object.freeze({
    code,
    class: errorClass,
    operation,
    severity: "error",
    retryability: "after-correction",
    terminalOutcome,
    contractId: "sytui.core",
    contractRevision: SYTUI_CORE_REVISION,
    instanceId: null,
    generation: null,
    correlationId: null,
    traceId: null,
    cause,
    redacted: true,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
  });
  return Object.freeze({ ok: false, error });
}

export function validateViewport(viewport: MemoryViewport): MemoryHostResult<MemoryViewport> {
  if (
    !Number.isSafeInteger(viewport.columns) ||
    !Number.isSafeInteger(viewport.rows) ||
    viewport.columns < 1 ||
    viewport.rows < 1 ||
    viewport.columns > 1_000_000 ||
    viewport.rows > 1_000_000
  ) {
    return memoryFailure(
      "SYTUI_HOST_INVALID_VIEWPORT",
      "invalid-input",
      "host.resize",
      "positive viewport dimensions no larger than 1000000",
      "invalid viewport dimensions",
      "provide positive safe-integer columns and rows",
      "rejected",
    );
  }
  return memorySuccess(Object.freeze({ columns: viewport.columns, rows: viewport.rows }));
}

export function validateViewportOrThrow(viewport: MemoryViewport): MemoryViewport {
  const checked = validateViewport(viewport);
  if (!checked.ok) throw new RangeError(checked.error.remedy);
  return checked.value;
}

export function normalizeWriterFaultsOrThrow(
  faults: readonly WriterFault[],
): readonly WriterFault[] {
  for (const fault of faults) {
    if (!Number.isSafeInteger(fault.offset) || fault.offset < 0) {
      throw new RangeError("writer fault offsets must be non-negative safe integers");
    }
    if (
      fault.kind === "short-write" &&
      (!Number.isSafeInteger(fault.acceptedBytes) || fault.acceptedBytes < 1)
    ) {
      throw new RangeError("short-write faults must accept at least one byte");
    }
  }
  return Object.freeze(faults.map((fault) => Object.freeze({ ...fault })));
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
