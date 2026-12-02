import { describe, expect, it } from "vitest";
import { agentsFromQueue } from "../../../../../apps/sypi/src/runtime/subagents.ts";
import { childStatus } from "./harness.tsx";
import { usageText } from "../../../../../apps/sypi/src/features/subagents/usage.ts";
import { configWith } from "../testing.tsx";

describe("child usage", () => {
  const usage = { inputTokens: 5000, outputTokens: 20, cachedInputTokens: 100 };
  it("flows from the runtime's status into the agent view", () => {
    const [view] = agentsFromQueue([childStatus("r", { usage })], [], 0);
    expect(view?.usage).toEqual(usage);
    expect(agentsFromQueue([childStatus("r")], [], 0)[0]?.usage).toBeUndefined();
  });
  it("reads as tokens, with cost only when the runtime knew it", () => {
    const { stats } = configWith({});
    expect(usageText(usage, stats)).toBe("5,000 in \u00b7 20 out \u00b7 100 cached");
    expect(usageText({ ...usage, costMicroUsd: 2500 }, stats)).toContain("$0.00");
    expect(usageText({ ...usage, inputTokens: 0, outputTokens: 0 }, stats)).toBeUndefined();
  });
});
