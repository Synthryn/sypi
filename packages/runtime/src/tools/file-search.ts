import type { FileHandle } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { MAX_FILE_READ_BYTES, readFileRange, type FileReadRange } from "./file-read.ts";
import { capLine } from "./line-cap.ts";

export const MAX_FILE_SEARCH_QUERY_BYTES = 4 * 1024;
export const MAX_FILE_SEARCH_RESULTS = 1_000;
/** A NUL this early marks a binary file (git's own test): nothing past it is read. */
const BINARY_PROBE_BYTES = 8 * 1024;

interface FileSearchResult {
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

export function validateFileSearchRange(value: unknown): FileReadRange {
  if (value === null || typeof value !== "object") {
    throw new TypeError("file search requires an explicit byte range");
  }
  const { offset, length } = value as FileReadRange;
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

export function validateFileSearchResultLimit(value: unknown): number {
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
  const { offset, length } = validateFileSearchRange(range);
  validateFileSearchResultLimit(maxResults);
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
    const probing = diagnoseEncoding && bytesRead === 0;
    const requestedBytes = Math.min(remaining, probing ? BINARY_PROBE_BYTES : MAX_FILE_READ_BYTES);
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
    if (probing && diagnostic === "nul-byte") break;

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

export type SearchLine = {
  /** Byte offset of the match in the file. */
  readonly offset: number;
  /** 1-based line number. */
  readonly line: number;
  readonly text: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
};

const REGEX_BUDGET_MS = 2_000;

/** The bytes without a final, cut-off multi-byte character. */
function withoutPartialCharacter(bytes: Buffer): Buffer {
  for (let back = 1; back <= Math.min(3, bytes.length); back += 1) {
    const byte = bytes[bytes.length - back] as number;
    if ((byte & 0xc0) === 0x80) continue;
    const needed = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return needed > back ? bytes.subarray(0, bytes.length - back) : bytes;
  }
  return bytes;
}

/**
 * Searches decoded text for a regular expression or a (possibly case-insensitive) literal and
 * returns each matching line with its context. A pattern that runs past its time budget stops the
 * search with an error rather than hanging the runtime.
 */
export async function searchFileText(
  fileHandle: FileHandle,
  query: string,
  mode: {
    readonly regex: boolean;
    readonly caseInsensitive: boolean;
    readonly before: number;
    readonly after: number;
  },
  range: FileReadRange,
  maxResults: number,
  signal?: AbortSignal,
): Promise<FileSearchResult & { readonly lines: readonly SearchLine[] }> {
  checkedQuery(query);
  const { offset, length } = validateFileSearchRange(range);
  validateFileSearchResultLimit(maxResults);
  const source = mode.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const pattern = new RegExp(source, `gu${mode.caseInsensitive ? "i" : ""}`);

  const chunks: Buffer[] = [];
  let bytesRead = 0;
  while (bytesRead < length) {
    signal?.throwIfAborted();
    const probing = bytesRead === 0;
    const requested = Math.min(
      length - bytesRead,
      probing ? BINARY_PROBE_BYTES : MAX_FILE_READ_BYTES,
    );
    const { bytes } = await readFileRange(fileHandle, {
      offset: offset + bytesRead,
      length: requested,
    });
    if (bytes.length === 0) break;
    chunks.push(bytes);
    bytesRead += bytes.length;
    if (bytes.length < requested || (probing && bytes.includes(0))) break;
  }
  let bytes: Buffer = Buffer.concat(chunks);
  const atEnd = bytesRead < length;
  if (!atEnd && bytesRead === length) {
    const size = (await fileHandle.stat({ bigint: true })).size;
    if (BigInt(offset + bytesRead) < size) bytes = withoutPartialCharacter(bytes);
  }
  const base = {
    offset,
    requestedBytes: length,
    bytesRead,
    truncated: false,
    matches: [],
  } as const;
  if (bytes.includes(0)) return { ...base, diagnostic: "nul-byte", lines: [] };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { ...base, diagnostic: "invalid-utf-8", lines: [] };
  }
  // Match positions are found under a time limit, in a context with nothing else to reach.
  const found = runInNewContext(
    `(() => { const found = []; let m; pattern.lastIndex = 0;
      while ((m = pattern.exec(text)) !== null) {
        if (m[0].length === 0) pattern.lastIndex += 1;
        found.push(m.index);
        if (found.length > limit * 4 + 64) break;
      }
      return found; })()`,
    { pattern, text, limit: maxResults },
    { timeout: REGEX_BUDGET_MS },
  ) as number[];
  signal?.throwIfAborted();

  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  // A trailing newline ends the last line; it does not start another.
  const lineCount = starts.length - (text.endsWith("\n") ? 1 : 0);
  const lineAt = (index: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] as number) <= index) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const lineText = (line: number): string =>
    capLine(
      text.slice(starts[line], (starts[line + 1] ?? text.length + 1) - 1).replace(/\r$/u, ""),
    );
  const lines: SearchLine[] = [];
  let truncated = false;
  let lastLine = -1;
  let consumed = 0;
  let consumedBytes = 0;
  for (const index of found) {
    const line = lineAt(index);
    if (line === lastLine) continue;
    if (lines.length === maxResults) {
      truncated = true;
      break;
    }
    lastLine = line;
    consumedBytes += Buffer.byteLength(text.slice(consumed, index), "utf8");
    consumed = index;
    const before = Array.from({ length: Math.min(mode.before, line) }, (_, k) =>
      lineText(line - Math.min(mode.before, line) + k),
    );
    const after = Array.from(
      { length: Math.max(0, Math.min(mode.after, lineCount - 1 - line)) },
      (_, k) => lineText(line + 1 + k),
    );
    lines.push({
      offset: offset + consumedBytes,
      line: line + 1,
      text: lineText(line),
      ...(before.length > 0 ? { before } : {}),
      ...(after.length > 0 ? { after } : {}),
    });
  }
  return {
    offset,
    requestedBytes: length,
    bytesRead,
    matches: lines.map((entry) => entry.offset),
    truncated,
    lines,
  };
}
