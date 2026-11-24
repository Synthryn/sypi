import { describe, expect, it } from "vitest";
import { derivedIntent } from "./run-tools.ts";

const delegate = {
  alias: "t_0",
  plugin: { key: { packageId: "subagents", contributionId: "delegate-tool" } },
};

describe("derived intent of a package tool", () => {
  it("names the package, its tool, the role and the task, never the model-facing alias", () => {
    const text = derivedIntent({
      kind: "mcp-tool",
      binding: delegate,
      arguments: { role: "scout", task: "Find the greeting" },
    });
    expect(text).toBe("Call subagents delegate (scout): Find the greeting");
  });

  it("falls back to the package and tool names with no arguments, and keeps the alias for MCP tools", () => {
    expect(derivedIntent({ kind: "mcp-tool", binding: delegate })).toBe("Call subagents delegate");
    expect(derivedIntent({ kind: "mcp-tool", binding: { alias: "mcp_1" } })).toBe("Call mcp_1");
  });
});
