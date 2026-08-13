import { Type } from "typebox";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import { profileFieldCatalog } from "../src/core/profile-catalog.ts";
import { PROFILE_FIELDS, STRICT_FIELDS } from "../src/core/profile-registry.ts";
import { PROFILE_TAIL_FIELDS } from "../src/core/profile-registry-tail.ts";
import { profileFieldLabel } from "../src/modes/interactive/components/profile-field-editor.ts";

const PROFILE_SCHEMA = Type.Object(PROFILE_FIELDS);

describe("profile field registry", () => {
  it("includes every tail declaration by reference", () => {
    for (const [name, field] of Object.entries(PROFILE_TAIL_FIELDS)) {
      expect(PROFILE_FIELDS[name as keyof typeof PROFILE_FIELDS]).toBe(field);
    }
  });

  it("keeps the strict runtime field roster ordered", () => {
    expect(STRICT_FIELDS).toEqual([
      "tools",
      "subagentTools",
      "extensions",
      "permissions",
      "mcp",
      "model",
      "theme",
      "skills",
      "subagentPreset",
      "effort",
      "bashTimeout",
      "compaction",
      "memory",
      "rtk",
      "inclean",
      "toolresult",
    ]);
  });

  it("accepts declared field shapes and rejects invalid declared values", () => {
    expect(
      Value.Check(PROFILE_SCHEMA, {
        model: "anthropic/claude",
        extensions: { disabled: ["debug"] },
        digest: { maxShown: 10 },
      }),
    ).toBe(true);
    expect(Value.Check(PROFILE_SCHEMA, { extensions: { disabled: "debug" } })).toBe(false);
    expect(Value.Check(PROFILE_SCHEMA, { digest: { maxShown: "ten" } })).toBe(false);
    expect(Value.Check(PROFILE_SCHEMA, { memory: { aggressiveness: "max" } })).toBe(true);
    expect(Value.Check(PROFILE_SCHEMA, { memory: { aggressiveness: "turbo" } })).toBe(false);
  });

  it("exposes closed scalar choices to the profile editor", () => {
    const fields = new Map(profileFieldCatalog().map((field) => [field.path, field]));

    expect(fields.get("memory.aggressiveness")).toMatchObject({
      kind: "string",
      options: ["low", "default", "high", "max"],
    });
    expect(fields.get("tools")).toMatchObject({ kind: "stringList" });
    expect(fields.get("subagentTools")).toMatchObject({ kind: "stringList" });
    expect(fields.get("sandbox.mode")).toMatchObject({ kind: "string" });
    expect(fields.get("statusline.order")?.kind).toBe("opaque");
  });

  it("uses neutral settings labels for strict response and change policies", () => {
    const fields = new Map(profileFieldCatalog().map((field) => [field.path, field]));
    const directOutput = fields.get("style.terseOutput");
    const minimumChange = fields.get("style.minimalSolution");
    if (directOutput === undefined || minimumChange === undefined) {
      throw new Error("style fields missing from profile registry");
    }

    expect(profileFieldLabel(directOutput)).toBe("direct output");
    expect(profileFieldLabel(minimumChange)).toBe("minimum correct change");
  });
});
