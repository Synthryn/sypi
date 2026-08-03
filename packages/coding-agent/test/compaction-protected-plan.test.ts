import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { AssistantMessage, Usage } from "@synthryn/sypi-ai/compat";
import { describe, expect, it } from "vitest";
import { prepareCompaction } from "../src/core/compaction/index.ts";
import type {
  CustomMessageEntry,
  SessionEntry,
  SessionMessageEntry,
} from "../src/core/session-manager.ts";

const TIMESTAMP = "2026-08-02T00:00:00.000Z";

function usage(): Usage {
  return {
    input: 100,
    output: 50,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 150,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function user(content: string): AgentMessage {
  return { role: "user", content, timestamp: 1 };
}

function assistant(content: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text: content }],
    usage: usage(),
    stopReason: "stop",
    timestamp: 1,
    api: "anthropic-messages",
    provider: "anthropic",
    model: "test-model",
  };
}

function messageEntry(
  id: string,
  parentId: string | null,
  message: AgentMessage,
): SessionMessageEntry {
  return { type: "message", id, parentId, timestamp: TIMESTAMP, message };
}

function planEntry(id: string, parentId: string): CustomMessageEntry {
  return {
    type: "custom_message",
    id,
    parentId,
    timestamp: TIMESTAMP,
    customType: "sypi.plan",
    content: "active plan ".repeat(500),
    display: true,
  };
}

describe("compaction protected plan", () => {
  it("keeps the user turn that owns the active plan", () => {
    const oldUser = messageEntry("old-user", null, user("old request ".repeat(20_000)));
    const oldAssistant = messageEntry(
      "old-assistant",
      oldUser.id,
      assistant("old response ".repeat(20_000)),
    );
    const currentUser = messageEntry("current-user", oldAssistant.id, user("current request"));
    const plan = planEntry("active-plan", currentUser.id);
    const currentAssistant = messageEntry(
      "current-assistant",
      plan.id,
      assistant("current response ".repeat(20_000)),
    );
    const entries: SessionEntry[] = [oldUser, oldAssistant, currentUser, plan, currentAssistant];

    const preparation = prepareCompaction(entries, {
      enabled: true,
      reserveTokens: 1,
      keepRecentTokens: 1,
      protectedRecentTokens: 1,
    });

    expect(preparation?.messagesToSummarize).toEqual([oldUser.message, oldAssistant.message]);
    expect(preparation?.firstKeptEntryId).toBe(currentUser.id);
  });
});
