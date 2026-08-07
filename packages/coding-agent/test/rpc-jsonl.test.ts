import { Readable } from "node:stream";
import { describe, expect, test } from "vitest";
import {
  attachJsonlLineReader,
  MAX_LINE_LENGTH,
  serializeJsonLine,
} from "../src/modes/rpc/jsonl.ts";

describe("RPC JSONL framing", () => {
  test("serializes strict JSONL records without escaping Unicode separators", () => {
    const line = serializeJsonLine({ text: "a\u2028b\u2029c" });

    expect(line).toContain("a\u2028b\u2029c");
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line.trim())).toEqual({ text: "a\u2028b\u2029c" });
  });

  test("splits on LF only and preserves U+2028/U+2029 inside payloads", async () => {
    const lines: string[] = [];
    const stream = Readable.from([serializeJsonLine({ text: "a\u2028b\u2029c" })]);

    const done = new Promise<void>((resolve) => {
      stream.on("end", resolve);
    });

    attachJsonlLineReader(stream, (line) => {
      lines.push(line);
    });

    await done;

    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({ text: "a\u2028b\u2029c" });
  });

  test("handles CRLF-delimited input", async () => {
    const lines: string[] = [];
    const stream = Readable.from([Buffer.from('{"a":1}\r\n{"b":2}\r\n')]);

    const done = new Promise<void>((resolve) => {
      stream.on("end", resolve);
    });

    attachJsonlLineReader(stream, (line) => {
      lines.push(line);
    });

    await done;

    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  test("emits a final line without trailing LF", async () => {
    const lines: string[] = [];
    const stream = Readable.from([Buffer.from('{"a":1}')]);

    const done = new Promise<void>((resolve) => {
      stream.on("end", resolve);
    });

    attachJsonlLineReader(stream, (line) => {
      lines.push(line);
    });

    await done;

    expect(lines).toEqual(['{"a":1}']);
  });

  test("bounds a newline-free line instead of growing the buffer without limit", async () => {
    const lines: string[] = [];
    // No newline at all: the reader must not wait for one that never comes,
    // and must not retain the oversized fragment while it waits.
    const stream = Readable.from([
      "x".repeat(MAX_LINE_LENGTH + 1),
      "\n",
      `${serializeJsonLine({ ok: true })}`,
    ]);

    const done = new Promise<void>((resolve) => {
      stream.on("end", resolve);
    });

    attachJsonlLineReader(stream, (line) => {
      lines.push(line);
    });

    await done;

    // Exactly one drop is reported (not one per chunk), the trailing
    // fragment up to the next newline is discarded rather than replayed,
    // and framing resumes correctly for the next real command.
    expect(lines).toHaveLength(2);
    // The dropped line is the "<line exceeded..." marker, which is never valid
    // JSON: it starts with '<', so JSON.parse rejects it on the first token.
    expect(() => JSON.parse(lines[0])).toThrow(/Unexpected token '<'/);
    expect(JSON.parse(lines[1])).toEqual({ ok: true });
  });

  test("bounds a single oversized line that already contains its terminator", async () => {
    const lines: string[] = [];
    const stream = Readable.from([
      `${"x".repeat(MAX_LINE_LENGTH + 1)}\n${serializeJsonLine({ ok: true })}`,
    ]);

    const done = new Promise<void>((resolve) => {
      stream.on("end", resolve);
    });

    attachJsonlLineReader(stream, (line) => {
      lines.push(line);
    });

    await done;

    expect(lines).toHaveLength(2);
    // Same marker as above: not valid JSON, so parsing it fails on the leading '<'.
    expect(() => JSON.parse(lines[0])).toThrow(/Unexpected token '<'/);
    expect(JSON.parse(lines[1])).toEqual({ ok: true });
  });
});
