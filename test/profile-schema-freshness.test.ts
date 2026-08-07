/**
 * Freshness gate for the committed `profile.schema.json`: the file is the
 * verbatim output of `npm run gen:schema` (scripts/gen-profile-schema.ts)
 * serializing PROFILE_DOC_SCHEMA, and oxfmt ignores it, so byte equality is
 * the contract. Fails when the schema source changes without a regeneration.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PROFILE_DOC_SCHEMA } from "../packages/coding-agent/src/core/profile-schema.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("profile schema freshness", () => {
  it("committed profile.schema.json is the generator's verbatim output", () => {
    const committed = readFileSync(join(ROOT, "profile.schema.json"), "utf8");
    expect(
      committed,
      "profile.schema.json drifted from PROFILE_DOC_SCHEMA — run `npm run gen:schema` and commit the result",
    ).toBe(`${JSON.stringify(PROFILE_DOC_SCHEMA, null, 2)}\n`);
  });
});
