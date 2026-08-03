import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@synthryn/sypi-ai";
import { describe, expect, it } from "vitest";
import { sanitizeToolPairs } from "../src/core/tool-pairs.ts";

function assistant(content: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: "openai-responses",
    provider: "openai",
    model: "test-model",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "toolUse",
    timestamp: 0,
  };
}

function toolResult(toolCallId: string): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    toolName: "read",
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 0,
  };
}

describe("sanitizeToolPairs", () => {
  it("keeps complete tool pairs", () => {
    const messages: AgentMessage[] = [
      assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: {} }]),
      toolResult("call-1"),
    ];

    expect(sanitizeToolPairs(messages)).toEqual(messages);
  });

  it("drops orphan results and dangling calls", () => {
    const messages: AgentMessage[] = [
      { role: "user", content: "hi", timestamp: 0 },
      assistant([
        { type: "text", text: "checking" },
        { type: "toolCall", id: "call-1", name: "read", arguments: {} },
        { type: "toolCall", id: "call-2", name: "read", arguments: {} },
      ]),
      toolResult("call-1"),
      toolResult("orphan"),
    ];

    const sanitized = sanitizeToolPairs(messages);
    expect(sanitized).toHaveLength(3);
    const result = sanitized[1];
    expect(result?.role).toBe("assistant");
    expect(result).toMatchObject({
      content: [
        { type: "text", text: "checking" },
        { type: "toolCall", id: "call-1", name: "read", arguments: {} },
      ],
    });
  });

  it("drops an assistant message emptied by an unresolved tool call", () => {
    const messages: AgentMessage[] = [
      assistant([{ type: "toolCall", id: "call-1", name: "read", arguments: {} }]),
    ];

    expect(sanitizeToolPairs(messages)).toEqual([]);
  });
});
