import { expect, test } from "vitest";
import type { ProviderModelInfo } from "../../../../packages/runtime/src/providers/_shared/model-info.ts";
import { modelSummary } from "../../../../packages/runtime/src/service/provider-model-summary.ts";

const info = (id: string): ProviderModelInfo => ({
  id,
  name: id,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
  source: "built-in",
});

test("a model lists the tiers it takes, with prices where known, and the choice that applies", () => {
  const summary = modelSummary(info("gpt-5"), undefined, {
    provider: "openai",
    tuning: { openaiTier: "priority" },
  });
  expect(summary.tiers).toEqual([
    { id: "auto" },
    { id: "default" },
    { id: "flex", multiplier: 0.5 },
    { id: "priority", multiplier: 2 },
  ]);
  expect(summary.chosenTier).toBe("priority");
  expect(summary.tierRefused).toBeUndefined();
});

test("a tier the model does not take is refused, not chosen; a provider without tiers lists none", () => {
  const refused = modelSummary(info("gpt-4o"), undefined, {
    provider: "openai",
    tuning: { modelTiers: { "gpt-4o": "flex" } },
  });
  expect(refused.tiers?.map(({ id }) => id)).toEqual(["auto", "default", "priority"]);
  expect(refused.chosenTier).toBeUndefined();
  expect(refused.tierRefused).toContain("flex");
  const fast = modelSummary(info("claude-opus-5-5"), undefined, {
    provider: "anthropic",
    tuning: { modelTiers: { "claude-opus-5-5": "fast" } },
  });
  expect(fast.chosenTier).toBe("fast");
  const none = modelSummary(info("llama"), undefined, { provider: undefined, tuning: {} });
  expect(none).not.toHaveProperty("tiers");
});

test("a tier's price is the one that model has", () => {
  const priority = (id: string) =>
    modelSummary(info(id), undefined, { provider: "openai", tuning: {} }).tiers?.find(
      (tier) => tier.id === "priority",
    )?.multiplier;
  expect(["gpt-5.5", "gpt-4.1", "gpt-6.2-sol", "gpt-5.4-nano"].map(priority)).toEqual([
    2.5,
    1.75,
    2,
    undefined,
  ]);
  const flex = modelSummary(info("gpt-6.2-sol"), undefined, { provider: "openai", tuning: {} });
  expect(flex.tiers?.map(({ id }) => id)).not.toContain("flex");
});

test("a Claude model with one window offers it whole; Haiku 5.5 says long prompts cost more", () => {
  const windows = (id: string) =>
    modelSummary({ ...info(id), contextWindow: 1_000_000 }, undefined, {
      provider: "anthropic",
      tuning: {},
    }).contextWindowOptions;
  expect(windows("claude-opus-5-6")).toEqual([
    expect.objectContaining({ tokens: 1_000_000, standard: true }),
  ]);
  expect(windows("claude-sonnet-4-5")?.map(({ tokens }) => tokens)).toEqual([200_000, 1_000_000]);
  expect(windows("claude-haiku-5-5")?.[0]?.note).toContain("100000");
});
