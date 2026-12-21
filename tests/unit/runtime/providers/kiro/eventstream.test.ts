import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { EventStreamDecoder } from "../../../../../packages/runtime/src/providers/kiro/eventstream.ts";

function frame(headers: Record<string, string>, payload: string): Uint8Array {
  const parts: number[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const n = Buffer.from(name);
    const v = Buffer.from(value);
    parts.push(n.length, ...n, 7, v.length >> 8, v.length & 255, ...v);
  }
  const headerBytes = Buffer.from(parts);
  const body = Buffer.from(payload);
  const total = 16 + headerBytes.length + body.length;
  const out = Buffer.alloc(total);
  out.writeUInt32BE(total, 0);
  out.writeUInt32BE(headerBytes.length, 4);
  out.writeUInt32BE(crc32(out.subarray(0, 8)), 8);
  headerBytes.copy(out, 12);
  body.copy(out, 12 + headerBytes.length);
  out.writeUInt32BE(crc32(out.subarray(0, total - 4)), total - 4);
  return out;
}

describe("kiro event stream decoder", () => {
  const a = frame(
    { ":message-type": "event", ":event-type": "assistantResponseEvent" },
    '{"content":"hi"}',
  );
  const b = frame({ ":message-type": "event", ":event-type": "toolUseEvent" }, '{"stop":true}');

  it("decodes frames split at every byte boundary", () => {
    const all = Buffer.concat([a, b]);
    const decoder = new EventStreamDecoder();
    const seen: string[] = [];
    for (const byte of all)
      for (const f of decoder.push(Uint8Array.of(byte))) seen.push(f.headers[":event-type"] ?? "");
    expect(seen).toEqual(["assistantResponseEvent", "toolUseEvent"]);
    expect(decoder.leftover).toBe(0);
  });

  it("rejects a corrupted message", () => {
    const bad = Buffer.from(a);
    bad[bad.length - 6] = (bad[bad.length - 6] ?? 0) ^ 1;
    expect(() => new EventStreamDecoder().push(bad)).toThrow(/CRC/);
  });
});
