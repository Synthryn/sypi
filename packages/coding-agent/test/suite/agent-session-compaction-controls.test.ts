import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  fauxAssistantMessage,
} from "@synthryn/sypi-ai/compat";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./harness.ts";

function createUsage(totalTokens: number) {
  return {
    input: totalTokens,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

/** Answer the summarization request with a canned summary, without a network call. */
function useSummaryStreamFn(harness: Harness, summary: string): void {
  harness.session.agent.streamFunction = (model) => {
    const stream = createAssistantMessageEventStream();
    queueMicrotask(() => {
      const message: AssistantMessage = {
        ...fauxAssistantMessage(summary),
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: createUsage(10),
      };
      stream.push({ type: "done", reason: "stop", message });
    });
    return stream;
  };
}

function seedCompactableSession(harness: Harness): void {
  harness.settingsManager.applyOverrides({ compaction: { keepRecentTokens: 1 } });
  const now = Date.now();
  harness.sessionManager.appendMessage({
    role: "user",
    content: [{ type: "text", text: "message to compact" }],
    timestamp: now - 1000,
  });
  const model = harness.getModel();
  const assistant: AssistantMessage = {
    ...fauxAssistantMessage("assistant response to compact", { timestamp: now - 500 }),
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: createUsage(100),
  };
  harness.sessionManager.appendMessage(assistant);
  harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;
}

describe("AgentSession compaction controls", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup();
    }
  });

  it("is not idle while a compaction is in flight", async () => {
    const harness = await createHarness();
    harnesses.push(harness);
    seedCompactableSession(harness);
    useSummaryStreamFn(harness, "summary");

    const idleWhileCompacting: boolean[] = [];
    harness.session.subscribe((event) => {
      if (event.type === "compaction_start") {
        idleWhileCompacting.push(harness.session.isIdle);
      }
    });

    expect(harness.session.isIdle).toBe(true);
    await harness.session.compact();

    expect(idleWhileCompacting).toEqual([false]);
    expect(harness.session.isIdle).toBe(true);
  });

  it("assigns the auto-compaction setting rather than toggling it", async () => {
    const harness = await createHarness();
    harnesses.push(harness);

    harness.session.setAutoCompactionEnabled(false);
    expect(harness.session.autoCompactionEnabled).toBe(false);

    harness.session.setAutoCompactionEnabled(false);
    expect(harness.session.autoCompactionEnabled).toBe(false);

    harness.session.setAutoCompactionEnabled(true);
    expect(harness.session.autoCompactionEnabled).toBe(true);
  });
});
