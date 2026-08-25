import type { AgentMessage, StreamFn } from "@synthryn/sypi-agent-core";
import type { AssistantMessage, AssistantMessageEventStream, Model } from "@synthryn/sypi-ai";
import { describe, expect, it, vi } from "vitest";
import {
  type CompactionPreparation,
  compact,
  generateBranchSummary,
  generateSummaryWithUsage,
} from "../src/core/compaction/index.ts";
import type { SessionEntry } from "../src/core/session-manager.ts";

/**
 * A summary stream that stops with `stopReason: "length"` was cut off at the
 * token cap mid-thought. These tests pin that such a result is never returned
 * as a completed summary (which the caller would persist), at both generation
 * sites: the history summary and the split-turn prefix summary.
 */
function response(stopReason: "stop" | "length", text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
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
    stopReason,
    timestamp: Date.now(),
  };
}

function streamOf(...responses: AssistantMessage[]) {
  const streamFn = vi.fn<StreamFn>();
  for (const message of responses) {
    streamFn.mockResolvedValueOnce({
      result: async () => message,
    } as AssistantMessageEventStream);
  }
  return streamFn;
}

function createModel(): Model<"anthropic-messages"> {
  return {
    id: "summary-model",
    name: "Summary Model",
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

const messages: AgentMessage[] = [
  { role: "user", content: "Summarize this.", timestamp: Date.now() },
];

describe("compaction summary truncation (stopReason length)", () => {
  it("rejects a summary cut off at the token cap instead of returning the partial text", async () => {
    await expect(
      generateSummaryWithUsage(
        messages,
        createModel(),
        2000,
        "test-key",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        streamOf(response("length", "## Goal\nCut off mid-wo")),
      ),
    ).rejects.toThrow(/truncated at the \d+-token output cap/);
  });

  it("fails the whole compaction when the turn-prefix summary is truncated", async () => {
    const preparation: CompactionPreparation = {
      firstKeptEntryId: "entry-keep",
      messagesToSummarize: messages,
      turnPrefixMessages: messages,
      isSplitTurn: true,
      tokensBefore: 60000,
      fileOps: { read: new Set(), written: new Set(), edited: new Set() },
      settings: { enabled: true, reserveTokens: 4000, keepRecentTokens: 20000 },
    };

    // History summary completes; the split-turn prefix summary hits the cap.
    const streamFn = streamOf(
      response("stop", "## Goal\nComplete history summary"),
      response("length", "## Original Request\nCut off mid-wo"),
    );

    await expect(
      compact(
        preparation,
        createModel(),
        "test-key",
        undefined,
        undefined,
        undefined,
        undefined,
        streamFn,
      ),
    ).rejects.toThrow(/Turn prefix summarization failed.*truncated/);
  });

  it("refuses a branch summary cut off at the token cap instead of persisting it", async () => {
    const entries: SessionEntry[] = [
      {
        type: "message",
        id: "entry-1",
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: "user", content: "Explore this branch.", timestamp: Date.now() },
      },
    ];
    const result = await generateBranchSummary(entries, {
      model: createModel(),
      apiKey: "test-key",
      signal: new AbortController().signal,
      streamFn: streamOf(response("length", "## Goal\nCut off mid-wo")),
    });
    expect(result.summary).toBeUndefined();
    expect(result.error).toMatch(/truncated at the \d+-token output cap/);
  });
});
