import {
  chosenTier,
  contextWindowChoice,
  modelTiers,
  offeredContextWindows,
  STANDARD_CONTEXT_WINDOW,
  type RequestTuning,
  type TierProvider,
} from "../../../protocol/src/model-controls.ts";
import type {
  ContextWindowOption,
  ProviderModelSummary,
} from "../../../protocol/src/provider-auth-contract.ts";
import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";

// Anthropic bills a request above its standard window at 2x input and 1.5x output.
// UNVERIFIED-OFFLINE: vendor documentation, not in the model listing; review when prices change.
const LONG_INPUT_MULTIPLIER = 2;
const LONG_OUTPUT_MULTIPLIER = 1.5;

/** The windows a model offers with their prices and the warning to show before a larger one is chosen. */
export function contextWindowOptions(
  model: ProviderModelInfo,
  provider: TierProvider | undefined,
): ContextWindowOption[] | undefined {
  const { contextWindow: max, pricing } = model;
  if (max === null) return undefined;
  const long = provider === "anthropic";
  return offeredContextWindows(max).map((tokens) => {
    // Only Anthropic's larger window is known to cost more; elsewhere the listed price is all there is.
    const price = (listed: number | undefined, multiplier: number) =>
      listed === undefined ? null : listed * (long ? multiplier : 1);
    if (tokens === offeredContextWindows(max)[0])
      return {
        tokens,
        inputPricePerMTok: pricing?.input ?? null,
        outputPricePerMTok: pricing?.output ?? null,
        standard: true,
        note: "Standard window at the listed price.",
        verified: pricing !== null,
      };
    return {
      tokens,
      inputPricePerMTok: price(pricing?.input, LONG_INPUT_MULTIPLIER),
      outputPricePerMTok: price(pricing?.output, LONG_OUTPUT_MULTIPLIER),
      standard: false,
      note: long
        ? "Long-context window; Anthropic bills the whole request at 2x input and 1.5x output (unverified)."
        : "Larger window; the provider's listing does not say whether long requests cost more (unverified).",
      verified: false,
      warning: long
        ? `A request above ${STANDARD_CONTEXT_WINDOW} tokens is billed at about 2x the input and 1.5x the output price (unverified).`
        : `A request above ${STANDARD_CONTEXT_WINDOW} tokens may cost more than the listed price; the provider's listing does not say.`,
    };
  });
}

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
  const options = contextWindowOptions(model, tiers?.provider);
  const chosenOption = options?.find((option) => option.tokens === choice.window);
  const tier =
    tiers?.provider === undefined ? undefined : chosenTier(tiers.tuning, tiers.provider, id);
  return {
    ...(tiers?.provider === undefined
      ? {}
      : { tiers: modelTiers(tiers.provider, id).map((entry) => ({ ...entry })) }),
    ...(tier?.tier === undefined ? {} : { chosenTier: tier.tier }),
    ...(tier?.refused === undefined ? {} : { tierRefused: tier.refused }),
    ...(options === undefined ? {} : { contextWindowOptions: options }),
    ...(chosenOption?.warning === undefined ? {} : { contextWindowWarning: chosenOption.warning }),
    ...(choice.window === undefined
      ? {}
      : {
          chosenContextWindow: choice.window,
          // What one request filling the chosen window costs in input tokens, at that window's price.
          fullWindowInputUsd:
            pricing &&
            ((chosenOption?.inputPricePerMTok ?? pricing.input) * choice.window) / 1_000_000,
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
