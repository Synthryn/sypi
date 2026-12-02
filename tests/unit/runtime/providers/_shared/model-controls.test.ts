import { expect, test } from "vitest";
import { withModelControls } from "../../../../../packages/runtime/src/providers/_shared/model-controls.ts";
import {
  modelCapabilities,
  type ModelControls,
} from "../../../../../packages/protocol/src/model-controls.ts";
import type { PrivateRuntimeProvider } from "../../../../../packages/runtime/src/service/application/types.ts";
import { captureChatCompletionsOptions } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions-options.ts";
import { serializeChatCompletionsRequestBody } from "../../../../../packages/runtime/src/providers/_dialects/chat-completions-body.ts";

const cases: readonly [string, string, ModelControls, string, unknown][] = [
  ["responses", "gpt-5", { effort: "high" }, "reasoning", { effort: "high" }],
  [
    "messages",
    "claude-sonnet-4-20250514",
    { thinking: "on", budget: 2048 },
    "thinking",
    { type: "enabled", budget_tokens: 2048 },
  ],
  ["responses", "gpt-5.2", { effort: "xhigh" }, "reasoning", { effort: "xhigh" }],
  ["messages", "claude-opus-4-6", { effort: "max" }, "thinking", { type: "adaptive" }],
  [
    "fireworks",
    "accounts/fireworks/models/gpt-oss-120b",
    { effort: "high" },
    "reasoning_effort",
    "high",
  ],
  [
    "bedrock-converse",
    "anthropic.claude-sonnet-4-20250514-v1:0",
    { thinking: "on", budget: 2048 },
    "additionalModelRequestFields",
    { thinking: { type: "enabled", budget_tokens: 2048 } },
  ],
  [
    "generate-content",
    "gemini-2.5-pro",
    { budget: 256 },
    "generationConfig",
    { thinkingConfig: { thinkingBudget: 256 } },
  ],
  ["deepseek", "deepseek-reasoner", { effort: "max" }, "reasoning_effort", "max"],
  ["cerebras", "gpt-oss-120b", { effort: "low" }, "reasoning_effort", "low"],
  ["groq", "openai/gpt-oss-20b", { effort: "medium" }, "reasoning_effort", "medium"],
  ["moonshot", "kimi-k2.6", { thinking: "off" }, "thinking", { type: "disabled", keep: null }],
  ["meta-responses", "Muse-Spark", { effort: "xhigh" }, "reasoning", { effort: "xhigh" }],
];
function fixture(family: string, model: string, fetcher: typeof fetch): PrivateRuntimeProvider {
  return {
    kind: ["deepseek", "cerebras", "groq", "moonshot", "fireworks", "local"].includes(family)
      ? "chat-completions"
      : family,
    service: family,
    selection: { model, accountId: "fixture", apiKey: "fixture-key" },
    credentialReference: "fixture-credential",
    modelReference: "fixture-model",
    label: "Fixture",
    fetcher,
    ...(family === "moonshot"
      ? {
          moonshot: {
            thinking: { type: "enabled", keep: "all" },
            maxCompletionTokens: 4096,
            responseMode: "sse",
            cacheWriteTtl: "5m",
          },
        }
      : {}),
  } as PrivateRuntimeProvider;
}
for (const [family, model, controls, field, expected] of cases) {
  test(`${family} ${model} admits supported controls and rejects forced values before transport`, async () => {
    const requests: Record<string, unknown>[] = [];
    const provider = fixture(family, model, async (_input, init) => {
      if (typeof init?.body !== "string") throw new Error("Expected JSON fixture body");
      requests.push(JSON.parse(init.body) as Record<string, unknown>);
      return new Response("ok");
    });
    const selected = withModelControls(provider, controls);
    const body =
      selected.kind === "chat-completions"
        ? serializeChatCompletionsRequestBody(
            { messages: [{ role: "user", content: "fixture" }] },
            model,
            captureChatCompletionsOptions(
              {
                service: selected.service ?? "openai",
                ...(selected.thinking ? { thinking: selected.thinking } : {}),
                ...(selected.cerebras ? { cerebras: selected.cerebras } : {}),
                ...(selected.groq ? { groq: selected.groq } : {}),
                ...(selected.fireworks ? { fireworks: selected.fireworks } : {}),
                ...(selected.moonshot ? { moonshot: selected.moonshot } : {}),
              },
              model,
            ),
          )
        : JSON.stringify({ max_tokens: 4096, inferenceConfig: { maxTokens: 4096 } });
    await selected.fetcher("https://fixture.invalid/inference", { body });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.[field]).toEqual(expected);
    expect(() => withModelControls(provider, { effort: "forced-unsupported" })).toThrow(
      /Unsupported/,
    );
    expect(requests).toHaveLength(1);
    expect(() =>
      withModelControls(fixture(family, "unknown-model", provider.fetcher), controls),
    ).toThrow(/Unsupported/);
  });
}
test("unknown and unsupported provider families retain defaults but refuse forced thinking", async () => {
  let sends = 0;
  for (const family of [
    "local",
    "xai-responses",
    "azure-responses",
    "bedrock-converse",
    "fireworks",
    "mistral",
    "openrouter",
  ]) {
    const provider = fixture(family, "unknown", async () => {
      sends++;
      return new Response("ok");
    });
    expect(() => withModelControls(provider, { thinking: "on" })).toThrow(/Unsupported/);
    await withModelControls(provider, {}).fetcher("https://fixture.invalid");
  }
  expect(sends).toBe(7);
});
test("thinking budget cannot exceed output or survive explicit off", async () => {
  let sends = 0;
  const provider = fixture("messages", "claude-sonnet-4-20250514", async () => {
    sends++;
    return new Response("ok");
  });
  expect(() => withModelControls(provider, { thinking: "off", budget: 2048 })).toThrow(
    /Unsupported/,
  );
  expect(() => withModelControls(provider, { budget: 1023 })).toThrow(/Unsupported/);
  expect(() =>
    withModelControls(provider, { budget: 2048 }).fetcher("https://fixture.invalid", {
      body: '{"max_tokens":1024}',
    }),
  ).toThrow(/smaller/);
  expect(sends).toBe(0);
});

test.each([
  ["claude-opus-4-6-20260101", ["low", "medium", "high", "max"], ["on", "off"]],
  ["claude-opus-4-7", ["low", "medium", "high", "xhigh", "max"], ["on", "off"]],
  ["claude-opus-4-5-20251101", ["low", "medium", "high"], ["on", "off"]],
  ["claude-sonnet-4-5-20250929", [], ["on", "off"]],
  ["claude-haiku-4-5", [], ["on", "off"]],
  ["claude-haiku-4-5-20251001", [], ["on", "off"]],
  ["claude-opus-4-1-20250805", [], ["on", "off"]],
])("Claude model %s reports its reasoning levels", (model, efforts, thinking) => {
  const found = modelCapabilities("anthropic", model);
  expect(found.efforts ?? []).toEqual(efforts);
  expect(found.thinking).toEqual(thinking);
});
