import { describe, expect, it } from "vitest";
import type {
  ClientTurnUsageCall,
  UsageReadback,
} from "../../../../packages/runtime/src/usage/reported.ts";
import { summarizeUsage } from "../../../../apps/sypi/src/runtime/usage.ts";

const identity = { runtimeId: "rt", historyId: "h", sessionId: "p" };

const readback = (
  status: UsageReadback["status"],
  calls: readonly ClientTurnUsageCall[],
): UsageReadback => ({
  identity,
  profileId: "p",
  submissionId: `sub-${calls.length}`,
  status,
  calls: calls.map((call, index) => ({
    effectId: `e${index}`,
    resultSequence: "1",
    outcome: null,
    usageStatus: status,
    call,
  })),
});

const messages = (
  input: number | null,
  output: number | null,
  cost?: number,
): ClientTurnUsageCall => ({
  request: 1,
  provider: "messages",
  inputTokens: input,
  outputTokens: output,
  cacheCreationInputTokens: null,
  cacheReadInputTokens: null,
  ...(cost === undefined ? {} : { costUsd: cost }),
});

const chat = (prompt: number, completion: number): ClientTurnUsageCall => ({
  request: 1,
  provider: "chat-completions",
  promptTokens: prompt,
  completionTokens: completion,
  totalTokens: prompt + completion,
  cachedPromptTokens: null,
  reasoningTokens: null,
});

describe("session usage totals", () => {
  it("is known when every call reported, across provider shapes", () => {
    const usage = summarizeUsage(
      [readback("available", [messages(100, 10, 0.5)]), readback("available", [chat(50, 5)])],
      false,
    );
    expect(usage.requests).toBe(2);
    expect(usage.input).toMatchObject({ value: 150, certainty: "known" });
    expect(usage.output).toMatchObject({ value: 15, certainty: "known" });
    expect(usage.cost).toMatchObject({ value: 0.5, certainty: "estimated" });
  });

  it("counts every model request of a turn that made several", () => {
    const usage = summarizeUsage(
      [readback("available", [messages(1, 1, 1), messages(1, 1, 1), messages(1, 1, 1)])],
      false,
    );
    expect(usage.requests).toBe(3);
  });

  it("is a lower-bound estimate when some calls or older requests are missing", () => {
    const partial = summarizeUsage(
      [readback("available", [messages(100, null)]), readback("unknown", [])],
      false,
    );
    expect(partial.input).toMatchObject({ value: 100, certainty: "estimated" });
    expect(partial.output).toMatchObject({ value: null, certainty: "unavailable" });
    const truncated = summarizeUsage([readback("available", [messages(1, 1, 1)])], true);
    expect(truncated.input.certainty).toBe("estimated");
  });

  it("is unavailable with no requests", () => {
    expect(summarizeUsage([], false).cost).toMatchObject({ value: null, certainty: "unavailable" });
  });
});

describe("estimated cost", () => {
  it("is added to the session total and marks it as an estimate", () => {
    const call = { ...messages(10, 10), estimatedCostUsd: 0.117 };
    const usage = summarizeUsage([readback("available", [call, messages(1, 1, 0.5)])], false);
    expect(usage.cost.value).toBeCloseTo(0.617);
    expect(usage.cost.certainty).toBe("estimated");
  });
});
