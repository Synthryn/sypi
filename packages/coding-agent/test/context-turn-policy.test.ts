import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it, vi } from "vitest";
import { pruneStaleToolOutput } from "../src/core/context-prune.ts";
import { COMPACTION_NUDGE_TYPE, ContextTurnPolicy } from "../src/core/context-turn-policy.ts";

function messages(): AgentMessage[] {
  return [
    { role: "user", content: [{ type: "text", text: "old request" }], timestamp: 1 },
    {
      role: "toolResult",
      toolCallId: "old-tool",
      toolName: "bash",
      content: [{ type: "text", text: "x".repeat(30_000) }],
      isError: false,
      timestamp: 2,
    },
    { role: "user", content: [{ type: "text", text: "recent request" }], timestamp: 3 },
    {
      role: "toolResult",
      toolCallId: "recent-tool",
      toolName: "read",
      content: [{ type: "text", text: "y".repeat(15_000) }],
      isError: false,
      timestamp: 4,
    },
    { role: "user", content: [{ type: "text", text: "current request" }], timestamp: 5 },
  ];
}

describe("context turn policy", () => {
  it("inspects each stale text block once while pruning", () => {
    const staleOutput = "x".repeat(30_000);
    let textReads = 0;
    const staleText = {
      type: "text" as const,
      get text(): string {
        textReads += 1;
        return staleOutput;
      },
    };
    const input = messages();
    const staleTool = input[1];
    if (staleTool?.role !== "toolResult") throw new Error("stale tool fixture missing");
    staleTool.content = [staleText];

    const result = pruneStaleToolOutput(input);

    expect(textReads).toBe(1);
    expect(result[1]).toMatchObject({
      role: "toolResult",
      content: [{ type: "text", text: expect.stringContaining("pruned to save context") }],
    });
  });

  it("nudges once and bounds stale output without extensions", async () => {
    const policy = new ContextTurnPolicy();
    const nudge = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const input = {
      messages: messages(),
      usage: { tokens: 87_000, contextWindow: 100_000, percent: 87 },
      cutPercent: 95,
      truncateToolResults: true,
      compactionPending: false,
      nudge,
    };

    const first = await policy.apply(input);
    await policy.apply(input);

    expect(nudge).toHaveBeenCalledTimes(1);
    expect(COMPACTION_NUDGE_TYPE).toBe("sypi.compaction.nudge");
    expect(first[1]).toMatchObject({
      role: "toolResult",
      content: [{ type: "text", text: expect.stringContaining("pruned to save context") }],
    });
    expect(first[3]).toEqual(input.messages[3]);
  });

  it("rearms after fill drops and never nudges across active compaction", async () => {
    const policy = new ContextTurnPolicy();
    const nudge = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const base = {
      messages: [] as AgentMessage[],
      cutPercent: 95,
      truncateToolResults: false,
      nudge,
    };
    await policy.apply({
      ...base,
      usage: { tokens: 87, contextWindow: 100, percent: 87 },
      compactionPending: true,
    });
    await policy.apply({
      ...base,
      usage: { tokens: 50, contextWindow: 100, percent: 50 },
      compactionPending: false,
    });
    await policy.apply({
      ...base,
      usage: { tokens: 87, contextWindow: 100, percent: 87 },
      compactionPending: false,
    });
    expect(nudge).toHaveBeenCalledTimes(1);
  });
});
