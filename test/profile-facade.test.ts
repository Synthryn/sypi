import { describe, expect, it } from "vitest";
import { PROFILE_FIELDS, PROFILE_TAIL_FIELDS } from "@synthryn/sypi-coding-agent";
import { PROFILE_DOC_SCHEMA } from "../packages/coding-agent/src/core/profile-schema.ts";
import { profileFieldCatalog } from "../packages/coding-agent/src/core/profile-catalog.ts";
import {
  readProfileDocument,
  writeProfileDocument,
} from "../packages/coding-agent/src/core/profile.ts";

describe("profile compatibility facade", () => {
  it("keeps registry, tail fields, catalog, schema, and document API reachable", () => {
    expect(PROFILE_FIELDS).toHaveProperty("budget");
    expect(PROFILE_TAIL_FIELDS).toHaveProperty("digest");
    expect(PROFILE_DOC_SCHEMA.properties).toHaveProperty("digest");
    expect(profileFieldCatalog()).toContainEqual(
      expect.objectContaining({ path: "budget.prefixTokens", kind: "number" }),
    );

    // The mtime-cached read was retired with the legacy facade; the profile
    // document read/write pair is its successor on the same stored shape.
    expect(typeof writeProfileDocument).toBe("function");
    expect(typeof readProfileDocument).toBe("function");
  });
});
