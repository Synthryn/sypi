import { describe, expect, it } from "vitest";
import { createHarness } from "./suite/harness.ts";

describe("AgentSession context runtime snapshot", () => {
  it("retains an immutable final prompt, options, and provider-bound messages", async () => {
    const harness = await createHarness();
    try {
      harness.session.agent.state.systemPrompt = "final prompt";
      const messages = [{ role: "user" as const, content: "original", timestamp: 1 }];
      harness.session.captureContextRuntimeSnapshot(messages);
      messages[0].content = "changed";

      const snapshot = harness.session.getContextRuntimeSnapshot();
      expect(snapshot).toMatchObject({
        systemPrompt: "final prompt",
        messages: [{ content: "original" }],
      });
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot?.messages)).toBe(true);
      expect(Object.isFrozen(snapshot?.messages[0])).toBe(true);
    } finally {
      harness.cleanup();
    }
  });
});
