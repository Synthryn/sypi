import { expect, it, vi } from "vitest";
import type { Journal, JournalScope } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  chatCompletionsUsageCalls,
  hasReportedCounts,
  neutralUsage,
  parseReportedUsage,
  reportedUsage,
  settleProviderUsage,
  type UsageObservation,
} from "../../../../packages/runtime/src/usage/reported.ts";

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

const scope: JournalScope = {
  identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
  clientId: "c",
  submissionId: "u",
};

it("stamps the wall-clock finish on the usage a settled call records", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_700_000_000_000);
  try {
    const seen: UsageObservation[] = [];
    const journal = { recordResult: () => Promise.resolve({ created: true, sequence: "4" }) };
    await settleProviderUsage({
      journal: journal as unknown as Journal,
      scope,
      effectId: "e",
      outcome: "completed",
      call: reportedUsage("responses", 1, { usage: { input_tokens: 3 } }),
      recordUsage: (observation) => void seen.push(observation),
    });
    expect(seen[0]?.call).toMatchObject({ inputTokens: 3, finishedAtMs: 1_700_000_000_000 });
    expect(parseReportedUsage(seen[0]?.call)?.finishedAtMs).toBe(1_700_000_000_000);
  } finally {
    vi.useRealTimers();
  }
});

it("reads receipts saved without a finish time and refuses a malformed one", () => {
  const old = reportedUsage("responses", 1, { usage: { input_tokens: 3 } });
  expect(parseReportedUsage(old)).toBeDefined();
  expect(parseReportedUsage(old)?.finishedAtMs).toBeUndefined();
  expect(parseReportedUsage({ ...old, finishedAtMs: 5 })?.finishedAtMs).toBe(5);
  expect(parseReportedUsage({ ...old, finishedAtMs: -1 })).toBeUndefined();
  expect(parseReportedUsage({ ...old, finishedAtMs: null })).toBeUndefined();
  expect(parseReportedUsage({ ...old, finishedAtMs: 1.5 })).toBeUndefined();
});

it("a finish time alone is not a reported count", () => {
  const empty = reportedUsage("responses", 1, {});
  expect(hasReportedCounts({ ...empty, finishedAtMs: 5 })).toBe(false);
});

it("counts cached prompt tokens inside the input whatever the API's convention", () => {
  const messages = neutralUsage({
    request: 1,
    provider: "messages",
    inputTokens: 10,
    outputTokens: 5,
    cacheCreationInputTokens: 20,
    cacheReadInputTokens: 70,
  });
  expect(messages).toMatchObject({ inputTokens: 100, outputTokens: 5, cachedInputTokens: 70 });
  const responses = neutralUsage({
    request: 1,
    provider: "responses",
    inputTokens: 100,
    outputTokens: 5,
    totalTokens: 105,
    cachedInputTokens: 70,
    reasoningOutputTokens: null,
    costUsd: 0.5,
  });
  expect(responses).toMatchObject({ inputTokens: 100, cachedInputTokens: 70, costUsd: 0.5 });
});
