import {
  chosenTier,
  contextWindowChoice,
  modelTiers,
  type RequestTuning,
  type TierProvider,
} from "../../../protocol/src/model-controls.ts";
import type { ProviderModelSummary } from "../../../protocol/src/provider-auth-contract.ts";
import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";

/** What a client may show of one model: everything the provider reported, nothing else. */
export function modelSummary(
  model: ProviderModelInfo,
  /** The context windows the person chose, by model id. */
  chosen?: Readonly<Record<string, number>>,
  /** Where the model is served and what tier the person chose; only OpenAI and Anthropic have tiers. */
  tiers?: {
    readonly provider: TierProvider | undefined;
    readonly tuning: RequestTuning | undefined;
  },
): ProviderModelSummary {
  const { id, name, contextWindow, maxOutputTokens, tools, vision, reasoning, pricing } = model;
  const choice = contextWindowChoice(chosen?.[id], contextWindow);
  const tier =
    tiers?.provider === undefined ? undefined : chosenTier(tiers.tuning, tiers.provider, id);
  return {
    ...(tiers?.provider === undefined
      ? {}
      : { tiers: modelTiers(tiers.provider, id).map((entry) => ({ ...entry })) }),
    ...(tier?.tier === undefined ? {} : { chosenTier: tier.tier }),
    ...(tier?.refused === undefined ? {} : { tierRefused: tier.refused }),
    ...(choice.window === undefined
      ? {}
      : {
          chosenContextWindow: choice.window,
          // What one request filling the chosen window costs in input tokens, at the listed price.
          fullWindowInputUsd: pricing && (pricing.input * choice.window) / 1_000_000,
        }),
    ...(choice.refused === undefined ? {} : { contextWindowRefused: choice.refused }),
    id,
    name,
    contextWindow,
    maxOutputTokens,
    tools,
    vision,
    reasoning: reasoning && {
      efforts: [...reasoning.efforts],
      thinking: [...reasoning.thinking],
      ...(reasoning.budget === undefined ? {} : { budget: { ...reasoning.budget } }),
    },
    pricing: pricing && { ...pricing },
  };
}
