/**
 * Freshness gate for the committed `profile.schema.json`: the file is the
 * verbatim output of `npm run gen:schema` (scripts/gen-profile-schema.ts)
 * serializing PROFILE_DOC_SCHEMA, and oxfmt ignores it, so byte equality is
 * the contract. The normative profile spec also records its digest, so a
 * schema change requires a classified spec revision.
 */
import { createHash } from "node:crypto";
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

  it("binds the generated schema digest to the normative profile spec", () => {
    const schema = readFileSync(join(ROOT, "profile.schema.json"), "utf8");
    const digest = createHash("sha256").update(schema).digest("hex");
    const spec = readFileSync(join(ROOT, "spec", "profile.md"), "utf8");

    expect(
      spec,
      "profile schema changed without updating spec/profile.md and its manifest revision",
    ).toContain(`Schema SHA-256: \`sha256:${digest}\``);
  });
});
