import type { Readable } from "node:stream";
import { StringDecoder } from "node:string_decoder";

/**
 * Serialize a single strict JSONL record.
 *
 * Framing is LF-only. Payload strings may contain other Unicode separators such as
 * U+2028 and U+2029. Clients must split records on `\n` only.
 */
export function serializeJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * A sender that never writes a newline would otherwise grow the line buffer
 * without bound. Comfortably above the largest legitimate frame — a
 * base64-encoded image payload — so no real command is ever cut off.
 */
export const MAX_LINE_LENGTH = 64 * 1024 * 1024;

export interface JsonlLineReaderOptions {
  onEnd?: () => void;
  onError?: (error: Error) => void;
}

/** Never valid JSON, so the caller's ordinary parse-error path reports the drop. */
const OVERSIZED_LINE_MARKER = "<line exceeded max length and was discarded>";

/**
 * Attach an LF-only JSONL reader to a stream.
 *
 * This intentionally does not use Node readline. Readline splits on additional
 * Unicode separators that are valid inside JSON strings and therefore does not
 * implement strict JSONL framing.
 */
export function attachJsonlLineReader(
  stream: Readable,
  onLine: (line: string) => void,
  options: JsonlLineReaderOptions = {},
): () => void {
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  // True while skipping the remainder of a line already reported as oversized,
  // waiting only for its terminating newline before resuming normal framing.
  let discardingOversizedLine = false;

  const emitLine = (line: string) => {
    onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
  };

  const onData = (chunk: string | Buffer) => {
    buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);

    while (true) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) {
        if (buffer.length > MAX_LINE_LENGTH) {
          if (!discardingOversizedLine) {
            discardingOversizedLine = true;
            emitLine(OVERSIZED_LINE_MARKER);
          }
          // No terminator yet; drop the unbounded fragment instead of retaining it.
          buffer = "";
        }
        return;
      }

      const line = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);

      if (discardingOversizedLine) {
        // This newline ends the run already reported above; resume normally.
        discardingOversizedLine = false;
        continue;
      }
      if (line.length > MAX_LINE_LENGTH) {
        emitLine(OVERSIZED_LINE_MARKER);
        continue;
      }
      emitLine(line);
    }
  };

  const onEnd = () => {
    buffer += decoder.end();
    // A leftover fragment of a line already reported as oversized is not a
    // real unterminated command; only emit genuine trailing content.
    if (buffer.length > 0 && !discardingOversizedLine) {
      emitLine(buffer);
    }
    buffer = "";
    options.onEnd?.();
  };

  const onError = (error: Error) => options.onError?.(error);

  stream.on("data", onData);
  stream.on("end", onEnd);
  stream.on("error", onError);

  return () => {
    stream.off("data", onData);
    stream.off("end", onEnd);
    stream.off("error", onError);
  };
}
