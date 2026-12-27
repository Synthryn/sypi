import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { open, rename, rm, type FileHandle } from "node:fs/promises";
import { setImmediate as nextTurn } from "node:timers/promises";
import { cutMiddle, headBytes, outputLimits, tailBytes } from "./output-limits.ts";

/**
 * A command's large output is kept beside its stored record, one file per stream, and the record
 * holds only its start and end. A file holds the stream's stored form (masked, control characters
 * escaped) escaped once more as the body of a JSON string, so the stored JSON with the whole output
 * can be served by offset without reading the output into memory.
 */

/** Output is stored with line feeds escaped, so a line ends at the escaped line feed. */
const SEPARATOR = "\\u000a";
/** The separator as a file holds it. */
const FILE_SEPARATOR = Buffer.from(JSON.stringify(SEPARATOR).slice(1, -1));
const STREAMS = ["stdout", "stderr"] as const;
/** What one stream keeps in the record, in memory and for the model and the card. */
const PREVIEW_BYTES = 1024 * 1024;
const READ_BYTES = 256 * 1024;
const OMITTED = /\[(\d+) bytes, (\d+) lines not shown here\]/u;
export type OutputSegments = () => Iterable<string>;
/** A stream to store beside the record: its pieces and their total size. */
export interface FullStream {
  readonly segments: OutputSegments;
  readonly bytes: number;
}
export type FullOutput = Partial<Record<(typeof STREAMS)[number], FullStream | undefined>>;

/** The stored JSON of an original, read by byte range. */
export interface StoredBytes {
  readonly length: number;
  read(start: number, end: number): Promise<Buffer>;
}

const countLines = (text: string): number => {
  let count = 0;
  for (let at = text.indexOf(SEPARATOR); at >= 0; at = text.indexOf(SEPARATOR, at + 1)) count += 1;
  return count;
};

/**
 * The start and end of a stream, or all of it when it is small. `whole` is false when the middle
 * was left out, so the stream has to be stored in full beside the record. Making a segment is slow
 * work, so other sessions get a turn after each.
 */
export async function outputPreview(segments: OutputSegments): Promise<{
  readonly text: string;
  readonly whole: boolean;
  readonly bytes: number;
}> {
  const limit = Math.min(PREVIEW_BYTES, outputLimits().maxBytes);
  let head = "";
  let startSize = 0;
  const tail: { readonly text: string; readonly bytes: number }[] = [];
  let endSize = 0;
  let droppedBytes = 0;
  let droppedLines = 0;
  for (const text of segments()) {
    await nextTurn();
    const bytes = Buffer.byteLength(text);
    if (startSize < limit / 2) {
      head += text;
      startSize += bytes;
      continue;
    }
    tail.push({ text, bytes });
    endSize += bytes;
    let first = tail[0];
    while (first !== undefined && endSize - first.bytes >= limit / 2) {
      tail.shift();
      endSize -= first.bytes;
      droppedBytes += first.bytes;
      droppedLines += countLines(first.text);
      first = tail[0];
    }
  }
  const kept = head + tail.map((part) => part.text).join("");
  if (droppedBytes === 0 && startSize + endSize <= limit)
    return { text: kept, whole: true, bytes: startSize + endSize };
  const total = startSize + endSize + droppedBytes;
  // Under a storage limit this small there is nothing more to keep than this start and end.
  const lost = total > outputLimits().maxBytes && outputLimits().maxBytes <= PREVIEW_BYTES;
  const text = cutMiddle(kept, limit, Number.MAX_SAFE_INTEGER, SEPARATOR, (cut, cutLines) => {
    const lines = cutLines + droppedLines;
    // Counted as shown: an escaped line feed is one byte of output.
    const bytes = cut + droppedBytes - lines * (SEPARATOR.length - 1);
    return lost
      ? `[output truncated: ${cut + droppedBytes} bytes omitted]`
      : `[${Math.max(0, bytes)} bytes, ${lines} lines not shown here]`;
  });
  return { text, whole: lost, bytes: total };
}

/** What a preview says it left out, so a later cut can still state the output's size. */
export function previewOmitted(text: string): { readonly bytes: number; readonly lines: number } {
  const match = OMITTED.exec(text);
  return { bytes: Number(match?.[1] ?? 0), lines: Number(match?.[2] ?? 0) };
}

const spoolPaths = (recordPath: string): string[] =>
  STREAMS.flatMap((name) => [`${recordPath}.${name}`, `${recordPath}.${name}.tmp`]);

/** Removes what `writeSpool` left for a record, an interrupted write included. */
export function removeSpool(recordPath: string): void {
  for (const path of spoolPaths(recordPath)) rmSync(path, { force: true });
}

/** A stream's pieces, its middle left out when it is larger than what may be kept to page. */
function* keptPieces({ segments, bytes }: FullStream): Generator<string> {
  const limit = outputLimits().maxBytes;
  if (bytes <= limit) return yield* segments();
  const half = Math.floor(limit / 2);
  let at = 0;
  let noted = false;
  for (const text of segments()) {
    const size = Buffer.byteLength(text);
    if (at < half) yield headBytes(text, half - at);
    const end = at + size - (bytes - half);
    if (end > 0) {
      if (!noted)
        yield `${SEPARATOR}[output truncated: ${bytes - 2 * half} bytes omitted]${SEPARATOR}`;
      noted = true;
      yield tailBytes(text, end);
    }
    at += size;
  }
}

/** Writes each stream of `full` beside the record, private to the user. */
export async function writeSpool(recordPath: string, full: FullOutput): Promise<void> {
  for (const name of STREAMS) {
    const stream = full[name];
    if (stream === undefined) continue;
    const path = `${recordPath}.${name}`;
    const temporary = `${path}.tmp`;
    await rm(temporary, { force: true });
    const handle = await open(temporary, "wx", 0o600);
    try {
      for (const text of keptPieces(stream))
        await handle.writeFile(JSON.stringify(text).slice(1, -1));
      await handle.sync();
      await rename(temporary, path);
    } finally {
      await handle.close();
      await rm(temporary, { force: true });
    }
  }
}

async function openSpool(path: string): Promise<FileHandle | undefined> {
  try {
    return await open(path, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** The stored command result's streams and the sizes of the files that hold them in full. */
async function spooled(
  recordPath: string,
  value: unknown,
): Promise<{
  readonly result: Record<string, unknown>;
  readonly files: ReadonlyMap<string, number>;
}> {
  const result = (value as { readonly result?: unknown } | null)?.result;
  const record = (typeof result === "object" && result !== null ? result : {}) as Record<
    string,
    unknown
  >;
  const files = new Map<string, number>();
  for (const name of STREAMS) {
    if (typeof record[name] !== "string") continue;
    const handle = await openSpool(`${recordPath}.${name}`);
    if (handle === undefined) continue;
    try {
      files.set(name, (await handle.stat()).size);
    } finally {
      await handle.close();
    }
  }
  return { result: record, files };
}

async function readRange(path: string, start: number, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const bytes = Buffer.alloc(length);
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await handle.read(bytes, offset, length - offset, start + offset);
      if (bytesRead === 0) throw new Error("stored output ended early");
      offset += bytesRead;
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

/** `value` as stored JSON, with any stream kept beside the record put back whole. */
export async function storedBytes(recordPath: string, value: unknown): Promise<StoredBytes> {
  const { result, files } = await spooled(recordPath, value);
  if (files.size === 0) {
    const bytes = Buffer.from(JSON.stringify(value), "utf8");
    return { length: bytes.length, read: async (start, end) => bytes.subarray(start, end) };
  }
  const mark = `spool-${randomUUID()}-`;
  const marked = { ...result };
  for (const name of files.keys()) marked[name] = `${mark}${name}`;
  // Text and stream names alternate.
  const parts = JSON.stringify({ ...(value as object), result: marked })
    .split(new RegExp(`${mark}(stdout|stderr)`, "u"))
    .map((part, index) => {
      if (index % 2 === 1) return { path: `${recordPath}.${part}`, length: files.get(part) ?? 0 };
      const bytes = Buffer.from(part, "utf8");
      return { bytes, length: bytes.length };
    });
  const length = parts.reduce((total, part) => total + part.length, 0);
  return {
    length,
    async read(start, end) {
      const out: Buffer[] = [];
      let position = 0;
      for (const part of parts) {
        const from = Math.max(0, start - position);
        const to = Math.min(part.length, end - position);
        position += part.length;
        if (to <= from) continue;
        out.push(
          "path" in part
            ? await readRange(part.path, from, to - from)
            : part.bytes.subarray(from, to),
        );
      }
      return Buffer.concat(out);
    },
  };
}

const decode = (bytes: Buffer): string =>
  (JSON.parse(`"${bytes.toString("utf8")}"`) as string).replaceAll(SEPARATOR, "\n");

async function* streamText(path: string, preview: string): AsyncGenerator<string> {
  const handle = await openSpool(path);
  if (handle === undefined) {
    yield preview.replaceAll(SEPARATOR, "\n");
    return;
  }
  try {
    const chunk = Buffer.alloc(READ_BYTES);
    let pending = Buffer.alloc(0);
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      // Cut after a line's end, which never falls inside an escape or a character.
      const at = pending.lastIndexOf(FILE_SEPARATOR);
      if (at < 0) continue;
      yield decode(pending.subarray(0, at + FILE_SEPARATOR.length));
      pending = pending.subarray(at + FILE_SEPARATOR.length);
    }
    if (pending.length > 0) yield decode(pending);
  } finally {
    await handle.close();
  }
}

/**
 * The whole output (stdout, then stderr) with real line feeds, a piece at a time; `undefined` when
 * the record holds all of it itself.
 */
export async function spooledText(
  recordPath: string,
  value: unknown,
): Promise<(() => AsyncIterable<string>) | undefined> {
  const { result, files } = await spooled(recordPath, value);
  if (files.size === 0) return undefined;
  return async function* () {
    for (const name of STREAMS) {
      const preview = result[name];
      yield* streamText(`${recordPath}.${name}`, typeof preview === "string" ? preview : "");
    }
  };
}
