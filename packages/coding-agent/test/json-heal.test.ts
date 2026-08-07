import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import {
  expectedStructuredJsonType,
  healJsonArgument,
  healToolArguments,
  parseLenientJson,
} from "../src/core/json-heal.ts";
import {
  createToolDefinitionFromAgentTool,
  wrapToolDefinition,
} from "../src/core/tools/tool-definition-wrapper.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

describe("tool argument JSON healing", () => {
  it("repairs complete malformed structural JSON without changing plain strings", () => {
    const parameters = Type.Object({
      edits: Type.Array(Type.Object({ oldText: Type.String() })),
      path: Type.String(),
    });
    expect(
      healToolArguments({ edits: "[{oldText:'before'},]", path: "[keep]" }, parameters),
    ).toEqual({
      edits: [{ oldText: "before" }],
      path: "[keep]",
    });
  });

  it("refuses incomplete and ambiguous values", () => {
    expect(healJsonArgument('[{"oldText":"before"', "array")).toBeUndefined();
    expect(
      expectedStructuredJsonType({ anyOf: [{ type: "string" }, { type: "array" }] }),
    ).toBeUndefined();
    expect(
      healToolArguments(
        { value: "[keep]" },
        Type.Object({ value: Type.Union([Type.String(), Type.Array(Type.String())]) }),
      ),
    ).toEqual({ value: "[keep]" });
  });

  it("runs before a tool's existing argument preparation", () => {
    const tool = wrapToolDefinition({
      name: "patch",
      label: "patch",
      description: "test tool",
      parameters: Type.Object({ changes: Type.Array(Type.Object({ path: Type.String() })) }),
      prepareArguments: (args) => {
        if (!isRecord(args) || !Array.isArray(args.changes)) throw new Error("missing changes");
        return {
          changes: args.changes.map((change) => {
            if (!isRecord(change) || typeof change.path !== "string")
              throw new Error("invalid change");
            return { path: change.path.trim() };
          }),
        };
      },
      execute: async () => ({ content: [], details: undefined }),
    });
    expect(tool.prepareArguments?.({ changes: "[{path:' src/a.ts '}]" })).toEqual({
      changes: [{ path: "src/a.ts" }],
    });
  });

  it("preserves post-authorization preparation through tool wrappers", async () => {
    const tool = wrapToolDefinition({
      name: "shell",
      label: "shell",
      description: "test tool",
      parameters: Type.Object({ command: Type.String() }),
      prepareExecutionArguments: (args) => ({
        command: args.command.replace("<sealed>", "restored"),
      }),
      execute: async () => ({ content: [], details: undefined }),
    });

    expect(await tool.prepareExecutionArguments?.({ command: "echo <sealed>" })).toEqual({
      command: "echo restored",
    });
    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    const reverseWrapped = createToolDefinitionFromAgentTool(tool).prepareExecutionArguments;
    if (reverseWrapped === undefined) throw new Error("execution preparation was not preserved");
    expect(
      await Reflect.apply(reverseWrapped, undefined, [
        { command: "echo <sealed>" },
        undefined,
        undefined,
      ]),
    ).toEqual({
      command: "echo restored",
    });
  });

  it("retains the useful parsed prefix for complete malformed input", () => {
    expect(parseLenientJson('[{"a":1,},{"b":2}]')).toEqual({
      ok: true,
      value: [{ a: 1 }, { b: 2 }],
    });
  });
});
