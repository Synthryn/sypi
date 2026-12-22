import { eventFrame } from "../../../../helpers/aws-event-stream.ts";
import { describe, expect, it } from "vitest";
import { EventStreamDecoder } from "../../../../../packages/runtime/src/providers/kiro/eventstream.ts";

describe("kiro event stream decoder", () => {
  const a = eventFrame("assistantResponseEvent", { content: "hi" });
  const b = eventFrame("toolUseEvent", { stop: true });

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
