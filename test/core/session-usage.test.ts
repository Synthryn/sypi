import { describe, expect, it } from "vitest";
import {
  assistantUsageMessage,
  computeTps,
  sessionCost,
  sessionTotals,
} from "../../core/session-usage.ts";

/** OAuth predicate fixture: anthropic (subscription) turns bill $0. */
function isAnthropicOAuth(provider: string): boolean {
  return provider === "anthropic";
}

describe("core/session-usage sessionTotals", () => {
  it("sums assistant token usage and ignores other entries", () => {
    const entries = [
      { type: "custom", customType: "x", data: {} },
      { type: "message", message: { role: "user", content: "hi" } },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 1000, output: 500, cacheRead: 100, cost: { total: 0.3 } },
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 200, output: 300, cacheRead: 50, cost: { total: 0.12 } },
        },
      },
    ];
    expect(sessionTotals(entries)).toEqual({ input: 1200, output: 800, cacheRead: 150 });
  });

  it("returns undefined when no assistant messages exist", () => {
    expect(sessionTotals([{ type: "custom", customType: "x", data: {} }])).toBeUndefined();
    expect(sessionTotals([])).toBeUndefined();
  });
});

describe("core/session-usage sessionCost", () => {
  it("counts cost only on non-OAuth (API-billed) turns", () => {
    const entries = [
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "anthropic",
          model: "claude-opus",
          usage: { input: 1, output: 1, cacheRead: 0, cost: { total: 5 } },
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          provider: "openrouter",
          model: "some-model",
          usage: { input: 1, output: 1, cacheRead: 0, cost: { total: 0.2 } },
        },
      },
    ];
    expect(sessionCost(entries, isAnthropicOAuth)).toBeCloseTo(0.2); // OAuth turn contributes $0
    expect(sessionCost([], isAnthropicOAuth)).toBeUndefined();
  });
});

describe("core/session-usage computeTps", () => {
  it("computes main-agent tps from output tokens vs request-start timestamp", () => {
    expect(computeTps({ usage: { output: 100 }, timestamp: 1000 }, 3000)).toBe(50);
    // zero / negative elapsed → undefined
    expect(computeTps({ usage: { output: 100 }, timestamp: 3000 }, 3000)).toBeUndefined();
    expect(computeTps({ usage: { output: 100 }, timestamp: 4000 }, 3000)).toBeUndefined();
    // missing usage/output/timestamp fields → undefined
    expect(computeTps({}, 1000)).toBeUndefined();
    expect(computeTps({ usage: {} }, 1000)).toBeUndefined();
    expect(computeTps(null, 1000)).toBeUndefined();
  });
});

describe("core/session-usage assistantUsageMessage", () => {
  it("narrows an assistant message with usage and rejects everything else", () => {
    const msg = assistantUsageMessage({
      type: "message",
      message: { role: "assistant", provider: "openai", model: "gpt", usage: { input: 5 } },
    });
    expect(msg?.usage["input"]).toBe(5);
    expect(msg?.record["provider"]).toBe("openai");

    expect(assistantUsageMessage(null)).toBeUndefined();
    expect(assistantUsageMessage({ type: "custom" })).toBeUndefined();
    expect(
      assistantUsageMessage({ type: "message", message: { role: "user", content: "hi" } }),
    ).toBeUndefined();
    expect(
      assistantUsageMessage({ type: "message", message: { role: "assistant" } }),
    ).toBeUndefined();
  });
});
