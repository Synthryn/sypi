import { SessionError } from "@synthryn/sypi-agent-core";
import { describe, expect, it } from "vitest";
import { decodeEntry } from "../src/sqlite/storage/session-entries.ts";
import { generateEntryId, isRecord } from "../src/sqlite/storage/shared.ts";

describe("generateEntryId", () => {
  // uuidv7's leading ~12 hex characters are timestamp-derived and effectively
  // constant across calls made within the same millisecond; only the last 4
  // bytes are unconditionally random (see uuidv7() in packages/ai). Slicing
  // the timestamp-derived prefix instead of the random tail means two
  // independent connections (each starting from their own empty exclusion
  // set, as two SqliteSessionStorage instances racing to append the same
  // session's first entry would) deterministically mint the identical id
  // whenever they happen to run in the same millisecond - not a rare random
  // collision, a guaranteed one.
  it("does not deterministically collide across independent callers", () => {
    const fromConnectionA = generateEntryId(new Set());
    const fromConnectionB = generateEntryId(new Set());
    expect(fromConnectionA).not.toBe(fromConnectionB);
  });

  it("avoids ids already present in the caller's exclusion set", () => {
    const used = new Set<string>();
    const first = generateEntryId(used);
    used.add(first);
    const second = generateEntryId(used);
    expect(second).not.toBe(first);
  });
});

describe("isRecord", () => {
  // Callers use it as the "payload is an object" gate before spreading the
  // parsed value into a decoded entry, and an array spread contributes numeric
  // keys instead of failing.
  it("rejects arrays", () => {
    expect(isRecord([])).toBe(false);
    expect(isRecord([1, 2])).toBe(false);
    expect(isRecord({})).toBe(true);
  });
});

describe("decodeEntry", () => {
  it("rejects a stored payload that is an array rather than an object", () => {
    expect(() =>
      decodeEntry({
        session_id: "session-1",
        id: "entry-1",
        entry_seq: 1,
        parent_id: null,
        type: "session_info",
        timestamp: "2026-01-01T00:00:00.000Z",
        payload: JSON.stringify(["surprise"]),
      }),
    ).toThrow(SessionError);
  });
});
