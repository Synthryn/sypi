import { describe, expect, it } from "vitest";
import { PROFILE_DOC_SCHEMA, profileFieldCatalog, readFileMtimeCached } from "../core/profile.ts";
import { PROFILE_FIELDS } from "../core/profile-registry.ts";
import { PROFILE_TAIL_FIELDS } from "../core/profile-registry-tail.ts";

describe("profile compatibility facade", () => {
  it("keeps registry, tail fields, catalog, schema, and cache API reachable", () => {
    expect(PROFILE_FIELDS).toHaveProperty("budget");
    expect(PROFILE_TAIL_FIELDS).toHaveProperty("digest");
    expect(PROFILE_DOC_SCHEMA.properties).toHaveProperty("digest");
    expect(profileFieldCatalog()).toContainEqual(
      expect.objectContaining({ path: "budget.prefixTokens", kind: "number" }),
    );

    const cache = new Map<
      string,
      { mtimeMs: number; ctimeMs?: number; size: number; value: string }
    >();
    expect(typeof readFileMtimeCached).toBe("function");
    expect(cache).toHaveLength(0);
  });
});
