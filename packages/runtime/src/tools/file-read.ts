import type { FileHandle } from "node:fs/promises";

export const DEFAULT_FILE_READ_BYTES = 64 * 1024;
const FILE_READ_BYTES_RANGE = { min: 4096, max: 256 * 1024 } as const;

/** Largest window one read returns, and the largest file a managed edit works on; set once at start. */
export let MAX_FILE_READ_BYTES = DEFAULT_FILE_READ_BYTES;

export function setMaxFileReadBytes(bytes: number): void {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < FILE_READ_BYTES_RANGE.min ||
    bytes > FILE_READ_BYTES_RANGE.max
  ) {
    throw new RangeError(
      `read window must be ${FILE_READ_BYTES_RANGE.min} to ${FILE_READ_BYTES_RANGE.max} bytes`,
    );
  }
  MAX_FILE_READ_BYTES = bytes;
}

export interface FileReadRange {
  readonly offset: number;
  readonly length: number;
}

interface FileReadMetadata {
  readonly offset: number;
  readonly requestedBytes: number;
  readonly bytesRead: number;
  readonly eof: boolean;
  readonly bytes: Buffer;
}

export type FileReadResult = FileReadMetadata &
  (
    | { readonly encoding: "utf-8"; readonly text: string }
    | {
        readonly encoding: "binary";
        readonly diagnostic:
          | { readonly code: "nul-byte"; readonly byteOffset: number }
          | { readonly code: "invalid-utf-8" };
      }
  );

function checkedFileHandle(value: unknown): FileHandle {
  if (value === null || typeof value !== "object") {
    throw new TypeError("file read requires an open Node FileHandle");
  }
  const handle = value as Partial<FileHandle>;
  if (
    typeof handle.fd !== "number" ||
    !Number.isSafeInteger(handle.fd) ||
    handle.fd < 0 ||
    typeof handle.stat !== "function" ||
    typeof handle.read !== "function" ||
    typeof handle.close !== "function"
  ) {
    throw new TypeError("file read requires an open Node FileHandle");
  }
  return value as FileHandle;
}

function checkedRange(range: FileReadRange): { offset: number; length: number } {
  if (range === null || typeof range !== "object") {
    throw new TypeError("file read requires an explicit byte range");
  }
  const { offset, length } = range;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError("file read offset must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError("file read length must be a non-negative safe integer");
  }
  if (length > MAX_FILE_READ_BYTES) {
    throw new RangeError(`file read length must not exceed ${MAX_FILE_READ_BYTES} bytes`);
  }
  if (!Number.isSafeInteger(offset + length)) {
    throw new RangeError("file read range exceeds safe integer bounds");
  }
  return { offset, length };
}

/** Reads caller-owned file bytes without changing or closing the supplied handle. */
export async function readFileRange(
  fileHandle: FileHandle,
  range: FileReadRange,
): Promise<FileReadResult> {
  const { offset, length } = checkedRange(range);
  const handle = checkedFileHandle(fileHandle);
  const start = BigInt(offset);
  const initialStats = await handle.stat({ bigint: true });
  if (!initialStats.isFile()) throw new TypeError("file read only supports regular files");
  if (start > initialStats.size) throw new RangeError("file read offset exceeds file size");

  const buffer = Buffer.alloc(length);
  let bytesRead = 0;
  while (bytesRead < length) {
    const remaining = length - bytesRead;
    const result = await handle.read(buffer, bytesRead, remaining, start + BigInt(bytesRead));
    if (
      !Number.isSafeInteger(result.bytesRead) ||
      result.bytesRead < 0 ||
      result.bytesRead > remaining
    ) {
      throw new Error("file handle returned an invalid read count");
    }
    if (result.bytesRead === 0) break;
    bytesRead += result.bytesRead;
  }

  const bytes = buffer.subarray(0, bytesRead);
  const finalStats = await handle.stat({ bigint: true });
  const metadata: FileReadMetadata = {
    offset,
    requestedBytes: length,
    bytesRead,
    eof: bytesRead < length || start + BigInt(bytesRead) >= finalStats.size,
    bytes,
  };
  const nulByteOffset = bytes.indexOf(0);
  if (nulByteOffset !== -1) {
    return {
      ...metadata,
      encoding: "binary",
      diagnostic: { code: "nul-byte", byteOffset: nulByteOffset },
    };
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { ...metadata, encoding: "utf-8", text };
  } catch {
    return { ...metadata, encoding: "binary", diagnostic: { code: "invalid-utf-8" } };
  }
}
