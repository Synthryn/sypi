import { Type } from "typebox";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import { PROFILE_TAIL_FIELDS } from "../src/core/profile-registry-tail.ts";

const TAIL_SCHEMA = Type.Object(PROFILE_TAIL_FIELDS);

describe("profile registry tail fields", () => {
  it("keeps the complete less-common field roster", () => {
    expect(Object.keys(PROFILE_TAIL_FIELDS)).toEqual([
      "digest",
      "goal",
      "astEdit",
      "view",
      "promptGuidelines",
      "promptDocs",
    ]);
  });

  it("accepts valid tail settings", () => {
    expect(
      Value.Check(TAIL_SCHEMA, {
        digest: { gitTimeoutMs: 2_000, maxShown: 10, subjectMax: 72 },
        goal: { maxContinuations: 50, maxOutputTokens: 400_000 },
        astEdit: { sgTimeoutMs: 120_000 },
        view: { maxMdFiles: 500 },
        promptGuidelines: [
          { text: "Answer in haiku.", enabled: false },
          { text: "Cite file:line." },
        ],
        promptDocs: false,
      }),
    ).toBe(true);
  });

  it("rejects invalid tail field types", () => {
    expect(Value.Check(TAIL_SCHEMA, { digest: { maxShown: "ten" } })).toBe(false);
    expect(Value.Check(TAIL_SCHEMA, { promptDocs: "yes" })).toBe(false);
    // The profile field is a guideline list, never the legacy boolean switch.
    expect(Value.Check(TAIL_SCHEMA, { promptGuidelines: true })).toBe(false);
    expect(Value.Check(TAIL_SCHEMA, { promptGuidelines: [{ text: "" }] })).toBe(false);
  });
});
