import { expect, it } from "vitest";
import { chatCompletionsUsageCalls, reportedUsage } from "./reported.ts";

it("only a provider contract establishing USD makes reported cost dollar evidence", () => {
  for (const [provider, usage, expected] of [
    ["openrouter-chat-completions", { cost: 0.25 }, 0.25],
    ["local-chat-completions", { cost: 0.25 }, undefined],
    ["local-chat-completions", { cost: 0.25, currency: "EUR" }, undefined],
    [undefined, { cost: 0.25 }, undefined],
  ] as const) {
    const source = { provider, usage };
    expect(reportedUsage("chat-completions", 1, source).costUsd).toBe(expected);
    expect(chatCompletionsUsageCalls([source])[0]?.costUsd).toBe(expected);
  }
});
