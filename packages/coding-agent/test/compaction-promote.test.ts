import type { AgentMessage, StreamFn } from "@synthryn/sypi-agent-core";
import type { AssistantMessage, AssistantMessageEventStream, Model } from "@synthryn/sypi-ai";
import { describe, expect, it, vi } from "vitest";
import { type CompactionPreparation, compact } from "../src/core/compaction/index.ts";
import { estimateTokens } from "../src/core/compaction/compaction.ts";
import {
  buildPromotedRequests,
  PROMOTED_REQUESTS_HEADING,
} from "../src/core/compaction/promote.ts";

function createUserMessage(text: string): AgentMessage {
  return { role: "user", content: text, timestamp: Date.now() };
}

function createAssistantMessage(text: string): AgentMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    timestamp: Date.now(),
    usage: {
      input: 10,
      output: 10,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 20,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-sonnet-4-5",
  };
}

/**
 * The compaction functions accept an optional `streamFn` seam that replaces
 * the provider call; driving it here keeps compaction hermetic and makes the
 * promoted section observable even though the summarizer never mentions it.
 */
function createStreamFn() {
  const streamFn = vi.fn<StreamFn>();
  streamFn.mockResolvedValue({
    result: async () => mockSummaryResponse,
  } as AssistantMessageEventStream);
  return streamFn;
}

const mockSummaryResponse: AssistantMessage = {
  role: "assistant",
  content: [{ type: "text", text: "## Goal\nTest summary" }],
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  usage: {
    input: 10,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 20,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: Date.now(),
};

function createModel(): Model<"anthropic-messages"> {
  return {
    id: "non-reasoning-model",
    name: "Non-reasoning Model",
    api: "anthropic-messages",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 8192,
  };
}

function createPreparation(messagesToSummarize: AgentMessage[]): CompactionPreparation {
  return {
    firstKeptEntryId: "entry-keep",
    messagesToSummarize,
    turnPrefixMessages: [],
    isSplitTurn: false,
    tokensBefore: 1000,
    fileOps: { read: new Set(), written: new Set(), edited: new Set() },
    settings: { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 },
  };
}

describe("buildPromotedRequests", () => {
  it("keeps turn-opening user messages verbatim, oldest first", () => {
    const section = buildPromotedRequests(
      [
        createUserMessage("original request with src/core/paths.ts"),
        createAssistantMessage("assistant reply"),
        createUserMessage("second request"),
      ],
      1000,
    );

    expect(section).toContain(PROMOTED_REQUESTS_HEADING);
    expect(section).toContain("### Request 1");
    expect(section).toContain("original request with src/core/paths.ts");
    expect(section).toContain("### Request 2");
    expect(section).toContain("second request");
    expect(section.indexOf("original request")).toBeLessThan(section.indexOf("second request"));
    expect(section).not.toContain("assistant reply");
  });

  it("returns an empty section when there are no user asks", () => {
    const section = buildPromotedRequests(
      [createAssistantMessage("reply"), createAssistantMessage("reply 2")],
      1000,
    );
    expect(section).toBe("");
  });

  it("drops the newest asks once the token budget is spent", () => {
    const ask = "a".repeat(80);
    const messages = [createUserMessage(ask), createUserMessage(ask), createUserMessage(ask)];
    const budget = 2 * estimateTokens(messages[0]);

    const section = buildPromotedRequests(messages, budget);

    expect(section).toContain("### Request 1");
    expect(section).toContain("### Request 2");
    expect(section).not.toContain("### Request 3");
  });

  it("truncates a single oversized ask to the budget head", () => {
    const longAsk = "keep this head ".repeat(500) + "UNIQUE-TAIL-MARKER";
    const message = createUserMessage(longAsk);
    const budget = estimateTokens(message) - 1;

    const section = buildPromotedRequests([message], budget);

    expect(section).toContain(PROMOTED_REQUESTS_HEADING);
    expect(section).toContain("keep this head");
    expect(section).toContain("truncated");
    expect(section).not.toContain("UNIQUE-TAIL-MARKER");
  });
});

describe("compact promotes requests", () => {
  it("preserves the original request verbatim when the summarizer drops it", async () => {
    const streamFn = createStreamFn();
    const preparation = createPreparation([
      createUserMessage("original request with src/core/paths.ts"),
      createAssistantMessage("some work"),
    ]);

    const result = await compact(
      preparation,
      createModel(),
      "test-key",
      undefined,
      undefined,
      undefined,
      undefined,
      streamFn,
    );

    expect(result.summary).toContain(PROMOTED_REQUESTS_HEADING);
    expect(result.summary).toContain("original request with src/core/paths.ts");
    expect(result.summary).toContain("## Goal\nTest summary");
  });

  it("promotes the split turn ask when only the turn prefix is summarized", async () => {
    const streamFn = createStreamFn();
    const preparation: CompactionPreparation = {
      ...createPreparation([]),
      turnPrefixMessages: [createUserMessage("split turn ask with exact path")],
      isSplitTurn: true,
    };

    const result = await compact(
      preparation,
      createModel(),
      "test-key",
      undefined,
      undefined,
      undefined,
      undefined,
      streamFn,
    );

    expect(result.summary).toContain("split turn ask with exact path");
    expect(streamFn).toHaveBeenCalledTimes(1);
  });
});
