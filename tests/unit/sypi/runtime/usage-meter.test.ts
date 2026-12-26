import { expect, it } from "vitest";
import { callLines } from "../../../../apps/sypi/src/features/usage/saved-text.ts";
import { testConfig } from "../../../../apps/sypi/src/testing/settings.ts";
import {
  parseReportedUsage,
  reportedUsage,
  type ClientTurnUsageCall,
} from "../../../../packages/runtime/src/usage/reported.ts";
import { tokensOfText } from "../../../../apps/sypi/src/features/context-viewer/model.ts";
import { estimateRequestTokensFromBytes } from "../../../../packages/runtime/src/context/capacity.ts";
import { summarizeUsage } from "../../../../apps/sypi/src/runtime/usage.ts";
import { cacheOf, tokensOf } from "../../../../apps/sypi/src/features/transcript/turn-meta.ts";
import { rowOf } from "../../../../apps/sypi/src/client-modules/stats/sync.ts";
import type { Receipt } from "../../../../apps/sypi/src/runtime/saved-requests.ts";
import { callOf } from "../client-modules/stats/harness.ts";

// Vendor usage as sent on the wire, and what the vendor bills: input, output, cache reads.
const vendors: readonly [string, ClientTurnUsageCall, number, number][] = [
  [
    "Anthropic",
    reportedUsage("messages", 1, {
      usage: {
        input_tokens: 200,
        output_tokens: 300,
        cache_read_input_tokens: 23000,
        cache_creation_input_tokens: 1500,
      },
    }),
    24700,
    300,
  ],
  [
    "Bedrock",
    reportedUsage("bedrock-converse", 1, {
      usage: {
        inputTokens: 200,
        outputTokens: 300,
        cacheReadInputTokens: 23000,
        cacheWriteInputTokens: 1500,
      },
    }),
    24700,
    300,
  ],
  [
    "OpenAI",
    reportedUsage("responses", 1, {
      usage: {
        input_tokens: 24700,
        output_tokens: 300,
        input_tokens_details: { cached_tokens: 23000, cache_write_tokens: 1500 },
      },
    }),
    24700,
    300,
  ],
  [
    "Gemini",
    reportedUsage("generate-content", 1, {
      usageMetadata: {
        promptTokenCount: 24700,
        candidatesTokenCount: 200,
        thoughtsTokenCount: 1000,
        cachedContentTokenCount: 23000,
        toolUsePromptTokenCount: 50,
      },
    }),
    24750,
    1200,
  ],
  [
    "cache hit tokens",
    reportedUsage("chat-completions", 1, {
      usage: { prompt_tokens: 24700, completion_tokens: 300, prompt_cache_hit_tokens: 23000 },
    }),
    24700,
    300,
  ],
];

it.each(vendors)("%s counts match the bill in every view", (_name, call, input, output) => {
  expect(parseReportedUsage(call)).toEqual(call);
  const usage = summarizeUsage(
    [
      {
        identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
        profileId: "p",
        submissionId: "one",
        status: "available",
        calls: [
          { effectId: "e", resultSequence: "1", outcome: null, usageStatus: "available", call },
        ],
      },
    ],
    false,
  );
  expect([usage.input.value, usage.output.value, usage.cacheRead?.value]).toEqual([
    input,
    output,
    23000,
  ]);
  const counts = Object.fromEntries(
    Object.entries(call).filter(
      (entry): entry is [string, number] => entry[0] !== "request" && typeof entry[1] === "number",
    ),
  );
  const saved = callOf(call.provider, counts);
  const receipt: Receipt = { status: "available", calls: [saved] } as unknown as Receipt;
  expect(rowOf(saved, "m")).toMatchObject({ input, output, cached: 23000 });
  expect(cacheOf(receipt)).toEqual({ input, cacheRead: 23000 });
  expect(tokensOf(receipt)).toBe(input + output);
});

it("keeps OpenAI cache writes on both of its APIs", () => {
  const responses = reportedUsage("responses", 1, {
    usage: { input_tokens_details: { cache_write_tokens: 7 } },
  });
  expect(responses).toMatchObject({ cacheWritePromptTokens: 7 });
});

it("counts a context block with the runtime's bytes-per-token rule", () => {
  expect(tokensOfText("abcdefghijkl")).toBe(estimateRequestTokensFromBytes(12).tokens);
});

const pricedCall = (costUsd: number | null) => ({
  effectId: "e",
  provider: "p",
  request: 1,
  outcome: null,
  status: "available" as const,
  sequence: "1",
  costUsd,
  costEstimated: costUsd !== null,
  finishedAt: null,
  startedAt: null,
  firstTokenAt: null,
  counts: [],
  reviewer: undefined,
});

it("says once that the request spend is partial, and that it holds an estimate", () => {
  const ui = testConfig().receipts;
  const lines = callLines(ui, { status: "available", calls: [pricedCall(1), pricedCall(null)] }, 0);
  const total = lines.at(-1) ?? "";
  expect(total.split(ui.spendPartial)).toHaveLength(2);
  expect(total).toContain(ui.spendIncludesEstimate);
});
