import { describe, expect, it } from "vitest";
import {
  CHECKPOINT_SESSION_ENTRY_TYPE,
  findCheckpointSessionEntry,
  isCheckpointSessionEntry,
  lastSessionEntryId,
} from "../src/core/checkpoint-session.ts";

describe("checkpoint session mappings", () => {
  it("reads the latest usable session entry id", () => {
    expect(lastSessionEntryId([])).toBeUndefined();
    expect(lastSessionEntryId([{ id: 4 }])).toBeUndefined();
    expect(lastSessionEntryId([{ id: "entry-4" }])).toBe("entry-4");
  });

  it("narrows only complete checkpoint mappings", () => {
    expect(
      isCheckpointSessionEntry({
        type: "custom",
        customType: CHECKPOINT_SESSION_ENTRY_TYPE,
        data: { commit: "abcdef0", trigger: "write", entryId: "entry-2" },
      }),
    ).toBe(true);
    expect(
      isCheckpointSessionEntry({
        type: "custom",
        customType: CHECKPOINT_SESSION_ENTRY_TYPE,
        data: { commit: "abcdef0" },
      }),
    ).toBe(false);
  });

  it("uses the final matching mapping for a resolved commit", () => {
    const entries: unknown[] = [
      {
        type: "custom",
        customType: CHECKPOINT_SESSION_ENTRY_TYPE,
        data: { commit: "abcdef0", trigger: "write", entryId: "one" },
      },
      { type: "custom", customType: "other", data: { commit: "abcdef0", trigger: "skip" } },
      {
        type: "custom",
        customType: CHECKPOINT_SESSION_ENTRY_TYPE,
        data: { commit: "abcdef0", trigger: "edit", entryId: "two" },
      },
    ];
    expect(findCheckpointSessionEntry(entries, "abcdef012345")).toEqual({
      commit: "abcdef0",
      trigger: "edit",
      entryId: "two",
    });
    expect(findCheckpointSessionEntry(entries, "1234567")).toBeUndefined();
  });
});
