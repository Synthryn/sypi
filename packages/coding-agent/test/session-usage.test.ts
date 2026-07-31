import { describe, expect, it } from "vitest";
import { assistantUsageMessage, sessionCost, sessionTotals } from "../src/core/session-usage.ts";

function isAnthropicOAuth(provider: string): boolean {
  return provider === "anthropic";
}

describe("session usage", () => {
  it("sums assistant usage and ignores other entries", () => {
    const entries = [
      { type: "custom", customType: "x", data: {} },
      { type: "message", message: { role: "user", content: "hi" } },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 1000, output: 500, cacheRead: 100, cacheWrite: 40, cost: { total: 0.3 } },
        },
      },
      {
        type: "message",
        message: {
          role: "assistant",
          usage: { input: 200, output: 300, cacheRead: 50, cacheWrite: 10, cost: { total: 0.12 } },
        },
      },
    ];
    expect(sessionTotals(entries)).toEqual({
      input: 1200,
      output: 800,
      cacheRead: 150,
      cacheWrite: 50,
    });
    expect(sessionTotals([{ type: "custom", customType: "x", data: {} }])).toBeUndefined();
    expect(sessionTotals([])).toBeUndefined();
  });

  it("counts cost only on non-OAuth turns", () => {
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
    expect(sessionCost(entries, isAnthropicOAuth)).toBeCloseTo(0.2);
    expect(sessionCost([], isAnthropicOAuth)).toBeUndefined();
  });

  it("narrows an assistant message with usage and rejects other entries", () => {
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
