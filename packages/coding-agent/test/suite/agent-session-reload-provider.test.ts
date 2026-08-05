import { fauxAssistantMessage } from "@synthryn/sypi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, getMessageText, type Harness } from "./harness.ts";

describe("AgentSession reload provider survival", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.cleanup();
    }
  });

  it("keeps a non-builtin provider registered across reload", async () => {
    const harness = await createHarness();
    harnesses.push(harness);

    harness.setResponses([fauxAssistantMessage("before reload")]);
    await harness.session.prompt("first");

    await harness.session.reload();

    // A resetApiProviders() in reload() wipes the faux (non-builtin) provider,
    // so this prompt would fail with a missing-provider error instead of
    // consuming the queued response.
    harness.setResponses([fauxAssistantMessage("after reload")]);
    await harness.session.prompt("second");

    const assistantMessages = harness.session.messages.filter(
      (message) => message.role === "assistant",
    );
    expect(assistantMessages).toHaveLength(2);
    const lastMessage = assistantMessages[1];
    if (!lastMessage || lastMessage.role !== "assistant") {
      throw new Error("expected an assistant reply after reload");
    }
    expect(getMessageText(lastMessage)).toBe("after reload");
    expect(lastMessage.stopReason).toBe("stop");
    expect(lastMessage.errorMessage).toBeUndefined();
    expect(harness.getPendingResponseCount()).toBe(0);
  });
});
