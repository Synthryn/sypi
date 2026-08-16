import type { AgentMessage } from "@synthryn/sypi-agent-core";
import { describe, expect, it } from "vitest";
import {
  formatPromptCacheAuditWarning,
  PromptCacheAuditService,
} from "../src/core/prompt-cache-audit.ts";
import { sanitizeToolPairs } from "../src/core/tool-pairs.ts";

function audit(service: PromptCacheAuditService, messages: readonly AgentMessage[]) {
  return service.audit({ systemPrompt: "stable system prompt", tools: [], messages });
}

function user(text: string): AgentMessage {
  return { role: "user", content: [{ type: "text", text }], timestamp: 1 };
}

describe("prompt cache audit", () => {
  it("makes a high-severity warning actionable", () => {
    expect(
      formatPromptCacheAuditWarning({
        turn: 1,
        findings: 17,
        high: 1,
        medium: 0,
        advisory: 16,
        worst: "high",
        issues: [
          {
            severity: "high",
            message:
              "system prompt contains a calendar date; it can change between turns and reduce prefix-cache reuse",
          },
        ],
      }),
    ).toBe(
      "cache audit: 1 high-severity item - system prompt contains a calendar date; it can change between turns and reduce prefix-cache reuse - run /tokens for the full breakdown",
    );
  });

  it("audits final transformed prefix, never live tail", () => {
    const service = new PromptCacheAuditService();
    const transformed = sanitizeToolPairs([
      {
        role: "toolResult",
        toolCallId: "orphan",
        toolName: "read",
        content: [{ type: "text", text: "2026-08-01" }],
        isError: false,
        timestamp: 1,
      },
      user("live 2026-08-01"),
    ]);

    const result = audit(service, transformed);
    expect(result.summary).toMatchObject({ findings: 0, high: 0, turn: 1 });

    const finalMessages: AgentMessage[] = [user("cached 2026-08-01"), user("live turn")];
    expect(audit(service, finalMessages).summary).toMatchObject({
      high: 1,
      worst: "high",
      turn: 2,
    });
    expect(audit(service, finalMessages).summary.issues).toEqual([
      expect.objectContaining({
        severity: "high",
        message: expect.stringContaining("cached message history contains a calendar date"),
      }),
    ]);
  });

  it("notifies once and cannot regress its last published summary", () => {
    const service = new PromptCacheAuditService();
    const olderTurn = service.beginTurn();
    const newerTurn = service.beginTurn();
    const newer = service.audit(
      { systemPrompt: "stable", tools: [], messages: [user("live")] },
      newerTurn,
    );
    const stale = service.audit(
      { systemPrompt: "2026-08-01", tools: [], messages: [user("live")] },
      olderTurn,
    );
    expect(stale.published).toBe(false);
    expect(service.getLastSummary()).toEqual(newer.summary);

    const risky = audit(service, [user("2026-08-01"), user("live")]);
    expect(risky.notify).toBe(true);
    expect(JSON.stringify(risky.summary)).not.toContain("2026-08-01");

    const clean = audit(service, [user("live")]);
    expect(clean.notify).toBe(false);
    expect(service.publish(risky.summary)).toBeUndefined();
    expect(service.getLastSummary()).toEqual(clean.summary);
  });
});
