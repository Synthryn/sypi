import type { FileHandle } from "node:fs/promises";
import { MAX_FILE_READ_BYTES, readFileRange, type FileReadRange } from "./file-read.ts";

export const MAX_FILE_SEARCH_QUERY_BYTES = 4 * 1024;
export const MAX_FILE_SEARCH_RESULTS = 1_000;

export interface FileSearchResult {
  readonly offset: number;
  readonly requestedBytes: number;
  readonly bytesRead: number;
  readonly matches: readonly number[];
  readonly truncated: boolean;
  readonly diagnostic?: "nul-byte" | "invalid-utf-8";
}

function checkedQuery(value: unknown): Buffer {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("file search query must be a non-empty string");
  }
  if (value.length > MAX_FILE_SEARCH_QUERY_BYTES) {
    throw new RangeError(
      "file search query must not exceed " + MAX_FILE_SEARCH_QUERY_BYTES + " UTF-8 bytes",
    );
  }
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || next < 0xdc00 || next > 0xdfff) {
        throw new TypeError("file search query must be well-formed Unicode");
      }
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new TypeError("file search query must be well-formed Unicode");
    }
  }
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > MAX_FILE_SEARCH_QUERY_BYTES) {
    throw new RangeError(
      "file search query must not exceed " + MAX_FILE_SEARCH_QUERY_BYTES + " UTF-8 bytes",
    );
  }
  return bytes;
}

function checkedRange(range: FileReadRange): FileReadRange {
  if (range === null || typeof range !== "object") {
    throw new TypeError("file search requires an explicit byte range");
  }
  const { offset, length } = range;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError("file search offset must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError("file search length must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(offset + length)) {
    throw new RangeError("file search range exceeds safe integer bounds");
  }
  return { offset, length };
}

function checkedMaxResults(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > MAX_FILE_SEARCH_RESULTS
  ) {
    throw new RangeError(
      "file search result limit must be between 1 and " + MAX_FILE_SEARCH_RESULTS,
    );
  }
  return value;
}

export function validateFileSearchQuery(value: unknown): void {
  checkedQuery(value);
}

export function validateFileSearchRange(value: unknown): FileReadRange {
  return checkedRange(value as FileReadRange);
}

export function validateFileSearchResultLimit(value: unknown): number {
  return checkedMaxResults(value);
}

function appendMatches(
  bytes: Buffer,
  query: Buffer,
  baseOffset: number,
  matches: number[],
  maxResults: number,
  boundaryBytes = 0,
): boolean {
  let from = 0;
  for (;;) {
    const index = bytes.indexOf(query, from);
    if (index === -1) return false;
    from = index + 1;
    if (boundaryBytes > 0 && (index >= boundaryBytes || index + query.length <= boundaryBytes)) {
      continue;
    }
    if (matches.length === maxResults) return true;
    matches.push(baseOffset + index);
  }
}

/** Searches literal UTF-8 query bytes in a caller-owned handle and byte range. */
export async function searchFileRange(
  fileHandle: FileHandle,
  query: string,
  range: FileReadRange,
  maxResults: number,
  diagnoseEncoding = false,
  signal?: AbortSignal,
): Promise<FileSearchResult> {
  const queryBytes = checkedQuery(query);
  const { offset, length } = checkedRange(range);
  checkedMaxResults(maxResults);
  signal?.throwIfAborted();

  const matches: number[] = [];
  let bytesRead = 0;
  let cursor = offset;
  let remaining = length;
  let carry: Buffer = Buffer.alloc(0);
  let truncated = false;
  const decoder = diagnoseEncoding ? new TextDecoder("utf-8", { fatal: true }) : undefined;
  let diagnostic: FileSearchResult["diagnostic"];

  if (length === 0) {
    await readFileRange(fileHandle, { offset, length: 0 });
  }
  while (remaining > 0) {
    signal?.throwIfAborted();
    const requestedBytes = Math.min(remaining, MAX_FILE_READ_BYTES);
    const chunk = (await readFileRange(fileHandle, { offset: cursor, length: requestedBytes }))
      .bytes;
    signal?.throwIfAborted();
    bytesRead += chunk.length;
    if (decoder) {
      if (chunk.includes(0)) diagnostic = "nul-byte";
      try {
        decoder.decode(chunk, { stream: true });
      } catch {
        diagnostic ??= "invalid-utf-8";
      }
    }

    if (carry.length > 0 && chunk.length > 0 && queryBytes.length > 1) {
      const prefix = chunk.subarray(0, Math.min(queryBytes.length - 1, chunk.length));
      const boundary = Buffer.concat([carry, prefix]);
      truncated = appendMatches(
        boundary,
        queryBytes,
        cursor - carry.length,
        matches,
        maxResults,
        carry.length,
      );
    }
    if (!truncated) {
      truncated = appendMatches(chunk, queryBytes, cursor, matches, maxResults);
    }

    const overlap = queryBytes.length - 1;
    if (overlap > 0) {
      if (chunk.length >= overlap) {
        carry = chunk.subarray(chunk.length - overlap);
      } else {
        const carryBytes = Math.min(carry.length, overlap - chunk.length);
        carry = Buffer.concat([carry.subarray(carry.length - carryBytes), chunk]);
      }
    }
    cursor += chunk.length;
    remaining -= chunk.length;
    if (truncated || chunk.length === 0 || chunk.length < requestedBytes) break;
  }

  if (
    decoder &&
    !truncated &&
    (remaining > 0 || BigInt(cursor) >= (await fileHandle.stat({ bigint: true })).size)
  ) {
    try {
      decoder.decode();
    } catch {
      diagnostic ??= "invalid-utf-8";
    }
  }
  return {
    offset,
    requestedBytes: length,
    bytesRead,
    matches: diagnostic ? [] : matches,
    truncated,
    ...(diagnostic ? { diagnostic } : {}),
  };
}
