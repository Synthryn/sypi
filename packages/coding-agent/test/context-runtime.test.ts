import { describe, expect, it } from "vitest";
import type { PromptCacheAuditSummary } from "../src/core/prompt-cache-audit.ts";
import { createHarness } from "./suite/harness.ts";

describe("AgentSession context runtime snapshot", () => {
  it("retains an immutable final prompt, options, and provider-bound messages", async () => {
    const harness = await createHarness();
    try {
      harness.session.agent.state.systemPrompt = "final prompt";
      const messages = [{ role: "user" as const, content: "original", timestamp: 1 }];
      const audit = {
        turn: 1,
        findings: 0,
        high: 0,
        medium: 0,
        advisory: 0,
        worst: undefined,
        issues: [],
      } satisfies PromptCacheAuditSummary;
      harness.session.captureContextRuntimeSnapshot(messages, audit);
      messages[0].content = "changed";

      const snapshot = harness.session.getContextRuntimeSnapshot();
      expect(snapshot).toMatchObject({
        systemPrompt: "final prompt",
        messages: [{ content: "original" }],
        promptCacheAudit: audit,
      });
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot?.messages)).toBe(true);
      expect(Object.isFrozen(snapshot?.messages[0])).toBe(true);
      expect(Object.isFrozen(snapshot?.promptCacheAudit)).toBe(true);
    } finally {
      harness.cleanup();
    }
  });
});
