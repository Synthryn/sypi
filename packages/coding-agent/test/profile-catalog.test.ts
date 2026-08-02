import { describe, expect, it } from "vitest";
import {
  blockDescription,
  getProfileField,
  profileFieldCatalog,
  setProfileField,
} from "../src/core/profile-catalog.ts";
import type { Profile } from "../src/core/profile-schema.ts";

const profile = (body: Omit<Profile, "name"> = {}): Profile => ({ name: "work", ...body });

describe("profile field catalog", () => {
  it("flattens scalar and one-level block fields with their edit kinds", () => {
    expect(profileFieldCatalog()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "model", kind: "string" }),
        expect.objectContaining({ path: "compaction.autoCompact", kind: "boolean" }),
        expect.objectContaining({ path: "extensions.disabled", kind: "stringList" }),
        expect.objectContaining({ path: "statusline.thresholds", kind: "opaque" }),
      ]),
    );
  });

  it("reads block descriptions and current scalar or nested values", () => {
    const current = profile({ model: "anthropic/claude", compaction: { threshold: 0.8 } });
    expect(blockDescription("compaction")).toContain("compaction tunables");
    expect(blockDescription("missing")).toBe("");
    expect(getProfileField(current, "model")).toBe("anthropic/claude");
    expect(getProfileField(current, "compaction.threshold")).toBe(0.8);
    expect(getProfileField(current, "compaction.missing")).toBeUndefined();
  });

  it("sets fields immutably without discarding sibling values", () => {
    const current = profile({ compaction: { autoCompact: false, threshold: 0.5 } });
    const next = setProfileField(current, "compaction.threshold", 0.9);
    expect(next.compaction).toEqual({ autoCompact: false, threshold: 0.9 });
    expect(current.compaction).toEqual({ autoCompact: false, threshold: 0.5 });
  });

  it("drops an emptied block and can clear a top-level scalar", () => {
    const current = profile({ model: "anthropic/claude", compaction: { threshold: 0.5 } });
    const withoutBlock = setProfileField(current, "compaction.threshold", undefined);
    expect(withoutBlock.compaction).toBeUndefined();
    expect(setProfileField(withoutBlock, "model", undefined).model).toBeUndefined();
  });
});
