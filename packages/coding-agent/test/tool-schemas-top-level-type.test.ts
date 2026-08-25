import { normalizeToolParameters } from "@synthryn/sypi-ai";
import { describe, expect, it } from "vitest";
import { askUserParameters } from "../src/core/tools/ask-user.ts";
import { createApplyPatchToolDefinition } from "../src/core/tools/apply-patch.ts";
import { createHashlineToolDefinition } from "../src/core/tools/hashline.ts";
import { createAllToolDefinitions } from "../src/core/tools/index.ts";
import { subagentToolParameters } from "../src/core/tools/subagent.ts";

/**
 * Every shipped builtin tool schema must reach providers with a top-level
 * JSON Schema "type". TypeBox unions (the edit tool) serialize as "anyOf"
 * without one, and strict providers such as DeepSeek reject that with a 400.
 * The serialization layer annotates object-member unions, so this asserts the
 * wire form rather than the raw TypeBox shape: a future schema that the
 * layer cannot annotate fails here instead of on a provider nobody exercises
 * locally.
 */
describe("shipped tool schemas", () => {
  const cwd = process.cwd();
  const definitions: Record<string, { parameters: unknown }> = {
    ...createAllToolDefinitions(cwd),
    hashline: createHashlineToolDefinition(),
    apply_patch: createApplyPatchToolDefinition(cwd, {}),
    ask_user: { parameters: askUserParameters },
    agent: { parameters: subagentToolParameters },
  };

  it("every shipped tool schema carries a top-level type on the provider wire", () => {
    for (const [name, definition] of Object.entries(definitions)) {
      const wireSchema = normalizeToolParameters(definition.parameters) as Record<string, unknown>;
      expect(wireSchema.type, `tool ${name}`).toBe("object");
    }
  });

  it("the edit union keeps its members while gaining the top-level type", () => {
    const definition = createAllToolDefinitions(cwd).edit;
    const union = definition.parameters as { anyOf: unknown[]; description?: string };
    expect(union).not.toHaveProperty("type");

    const wireSchema = normalizeToolParameters(union) as typeof union & {
      type: "object";
    };
    expect(wireSchema.type).toBe("object");
    expect(wireSchema.anyOf).toBe(union.anyOf);
    expect(wireSchema.description).toBe(union.description);
  });
});
