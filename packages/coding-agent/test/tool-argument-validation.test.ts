import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { describe, expect, test } from "vitest";
import { checkToolArguments } from "../src/core/json-heal.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";
import { createHarness, createHarnessWithExtensions, type Harness } from "./test-harness.ts";

interface ToolResultMessage {
  role: "toolResult";
  toolName: string;
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}

function toolResultMessages(harness: Harness): ToolResultMessage[] {
  return harness.sessionManager
    .getEntries()
    .filter(
      (entry): entry is Extract<typeof entry, { type: "message" }> => entry.type === "message",
    )
    .map((entry) => entry.message as ToolResultMessage)
    .filter((message) => message.role === "toolResult");
}

describe("checkToolArguments", () => {
  const parameters = Type.Object({
    count: Type.Number(),
    flag: Type.Boolean(),
  });

  test("accepts valid arguments", () => {
    expect(checkToolArguments("custom", { count: 3, flag: true }, parameters)).toEqual({
      ok: true,
    });
  });

  test("accepts values Typebox can convert (string number)", () => {
    expect(checkToolArguments("custom", { count: "3", flag: true }, parameters)).toEqual({
      ok: true,
    });
  });

  test("rejects mismatched values naming the tool and failing fields", () => {
    const result = checkToolArguments(
      "custom_tool",
      { count: "not-a-number", flag: "not-bool" },
      parameters,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain('tool "custom_tool"');
    expect(result.message).toContain("count");
    expect(result.message).toContain("flag");
  });

  test("rejects non-object arguments", () => {
    const result = checkToolArguments("custom_tool", "just a string", parameters);
    expect(result.ok).toBe(false);
  });
});

describe("host-side tool argument validation", () => {
  test("extension tool with invalid arguments returns an error result, not a crash", async () => {
    const harness = await createHarnessWithExtensions({
      responses: [
        {
          toolCalls: [{ name: "custom_tool", args: { count: "not-a-number", flag: "not-bool" } }],
        },
        "done",
      ],
      extensionFactories: [
        (api) => {
          api.registerTool({
            name: "custom_tool",
            label: "custom_tool",
            description: "custom",
            parameters: Type.Object({
              count: Type.Number(),
              flag: Type.Boolean(),
            }),
            execute: async () => ({
              content: [{ type: "text", text: "ran" }],
              details: undefined,
            }),
          });
        },
      ],
    });
    try {
      await harness.session.prompt("go");
      const results = toolResultMessages(harness);
      expect(results).toHaveLength(1);
      expect(results[0]?.toolName).toBe("custom_tool");
      expect(results[0]?.isError).toBe(true);
      const text = results[0]?.content.map((part) => part.text).join("") ?? "";
      expect(text).toContain('tool "custom_tool"');
      expect(text).toContain("count");
      expect(text).toContain("flag");
      // The tool must not have executed.
      expect(text).not.toContain("ran");
    } finally {
      harness.cleanup();
    }
  });

  test("healed stringified-JSON arguments pass the check and execute", async () => {
    let executed = false;
    const harness = await createHarnessWithExtensions({
      responses: [
        {
          toolCalls: [{ name: "custom_tool", args: { changes: "[{path:'a.ts'}]" } }],
        },
        "done",
      ],
      extensionFactories: [
        (api) => {
          api.registerTool({
            name: "custom_tool",
            label: "custom_tool",
            description: "custom",
            parameters: Type.Object({
              changes: Type.Array(Type.Object({ path: Type.String() })),
            }),
            execute: async () => {
              executed = true;
              return { content: [{ type: "text", text: "ran" }], details: undefined };
            },
          });
        },
      ],
    });
    try {
      await harness.session.prompt("go");
      expect(executed).toBe(true);
      const results = toolResultMessages(harness);
      expect(results[0]?.isError).not.toBe(true);
    } finally {
      harness.cleanup();
    }
  });

  test("built-in read tool: invalid argument returns an error result naming the field", async () => {
    const harness = await createHarness({
      responses: [{ toolCalls: [{ name: "read", args: { path: ["a.ts"] } }] }, "done"],
    });
    try {
      await harness.session.prompt("go");
      const results = toolResultMessages(harness);
      expect(results).toHaveLength(1);
      expect(results[0]?.toolName).toBe("read");
      expect(results[0]?.isError).toBe(true);
      const text = results[0]?.content.map((part) => part.text).join("") ?? "";
      expect(text).toContain('tool "read"');
      expect(text).toContain("path");
    } finally {
      harness.cleanup();
    }
  });

  test("built-in read tool: valid arguments execute normally", async () => {
    const harness = await createHarness({
      responses: [{ toolCalls: [{ name: "read", args: { path: "a.ts" } }] }, "done"],
    });
    try {
      writeFileSync(join(harness.tempDir, "a.ts"), "content\n", "utf-8");
      await harness.session.prompt("go");
      const results = toolResultMessages(harness);
      expect(results[0]?.isError).not.toBe(true);
    } finally {
      harness.cleanup();
    }
  });

  test("legacy edit arguments still pass through the prepareArguments shim", async () => {
    const harness = await createHarness({
      responses: [
        {
          toolCalls: [
            {
              name: "edit",
              args: { path: "a.ts", oldText: "before", newText: "after" },
            },
          ],
        },
        "done",
      ],
    });
    try {
      writeFileSync(join(harness.tempDir, "a.ts"), "before\n", "utf-8");
      await harness.session.prompt("go");
      const results = toolResultMessages(harness);
      // The shim normalizes to kind:replace; the check must not reject it.
      expect(results[0]?.isError).not.toBe(true);
    } finally {
      harness.cleanup();
    }
  });

  test("wrapper prepareArguments rejects invalid arguments for direct callers", () => {
    const tool = wrapToolDefinition({
      name: "custom_tool",
      label: "custom_tool",
      description: "custom",
      parameters: Type.Object({ count: Type.Number() }),
      execute: async () => ({ content: [], details: undefined }),
    });
    expect(tool.prepareArguments?.({ count: 3 })).toEqual({ count: 3 });
    expect(() => tool.prepareArguments?.({ count: "nope" })).toThrow(/tool "custom_tool"/);
  });
});
