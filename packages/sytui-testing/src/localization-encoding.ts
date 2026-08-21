import {
  normalizeJsonValue,
  serializeCanonicalJson,
  type CellFrame,
  type SceneSnapshot,
} from "@sytui/spec";

import type {
  LocalizationEncoder,
  LocalizationPipelineFailure,
  LocalizationTransaction,
  LocalizationWriteReceipt,
  LocalizationWriter,
} from "./localization-types.ts";

export type LocalizationBoundaryResult<T> =
  | Readonly<{ readonly ok: true; readonly value: T }>
  | Readonly<{
      readonly ok: false;
      readonly stage: LocalizationPipelineFailure["stage"];
      readonly error: string;
    }>;

const TEXT_ENCODER = new TextEncoder();

export function encodeFrame(
  encoder: LocalizationEncoder,
  scene: SceneSnapshot,
  frame: CellFrame,
): LocalizationBoundaryResult<LocalizationTransaction> {
  try {
    const transaction = encoder({ scene, frame });
    if (!isTransaction(transaction)) {
      return { ok: false, stage: "transaction", error: "encoder returned an invalid transaction" };
    }
    return { ok: true, value: transaction };
  } catch (cause: unknown) {
    return { ok: false, stage: "transaction", error: describeCause(cause) };
  }
}

export function writeTransaction(
  writer: LocalizationWriter,
  transaction: LocalizationTransaction,
): LocalizationBoundaryResult<LocalizationWriteReceipt> {
  try {
    const receipt = writer({ transaction });
    if (!isWriteReceipt(receipt)) {
      return { ok: false, stage: "write", error: "writer returned an invalid receipt" };
    }
    return { ok: true, value: receipt };
  } catch (cause: unknown) {
    return { ok: false, stage: "write", error: describeCause(cause) };
  }
}

export function defaultEncoder(input: {
  readonly scene: SceneSnapshot;
  readonly frame: CellFrame;
}): LocalizationTransaction {
  const bytes = Object.freeze([...TEXT_ENCODER.encode(canonical(input.frame))]);
  return Object.freeze({
    transactionId: input.frame.frameId,
    targetFrameId: input.frame.frameId,
    encodedBase64: toBase64(bytes),
    bytes,
    writeBoundaries: Object.freeze([0, bytes.length]),
  });
}

export function defaultWriter(input: {
  readonly transaction: LocalizationTransaction;
}): LocalizationWriteReceipt {
  return Object.freeze({ acceptedByteOffset: input.transaction.bytes.length, outcome: "accepted" });
}

export function canonical(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) throw new Error(`canonicalization failed: ${normalized.error.code}`);
  return serializeCanonicalJson(normalized.value);
}

function isTransaction(value: unknown): value is LocalizationTransaction {
  if (!isRecord(value)) return false;
  return (
    typeof value.transactionId === "string" &&
    typeof value.targetFrameId === "string" &&
    typeof value.encodedBase64 === "string" &&
    isByteArray(value.bytes) &&
    isBoundaryArray(value.writeBoundaries)
  );
}

function isWriteReceipt(value: unknown): value is LocalizationWriteReceipt {
  if (!isRecord(value)) return false;
  return (
    typeof value.acceptedByteOffset === "number" &&
    Number.isSafeInteger(value.acceptedByteOffset) &&
    value.acceptedByteOffset >= 0 &&
    (value.outcome === "accepted" || value.outcome === "short-write" || value.outcome === "failed")
  );
}

function isByteArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.every(
      (byte) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255,
    )
  );
}

function isBoundaryArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.every(
      (boundary) => typeof boundary === "number" && Number.isSafeInteger(boundary) && boundary >= 0,
    )
  );
}

function toBase64(bytes: readonly number[]): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += alphabet[first >> 2];
    output += alphabet[((first & 3) << 4) | ((second ?? 0) >> 4)];
    output += second === undefined ? "=" : alphabet[((second & 15) << 2) | ((third ?? 0) >> 6)];
    output += third === undefined ? "=" : alphabet[third & 63];
  }
  return output;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message}` : typeof cause;
}
