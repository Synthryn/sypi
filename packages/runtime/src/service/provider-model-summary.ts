import {
  chosenTier,
  contextWindowChoice,
  modelTiers,
  contextWindowPlan,
  STANDARD_CONTEXT_WINDOW,
  type RequestTuning,
  type TierProvider,
} from "../../../protocol/src/model-controls.ts";
import { anthropicLongPromptFrom } from "../../../protocol/src/provider-rules.ts";
import type {
  ContextWindowOption,
  ProviderModelSummary,
} from "../../../protocol/src/provider-auth-contract.ts";
import type { ProviderModelInfo } from "../providers/_shared/model-info.ts";

// Before Claude 4.6 Anthropic bills a request above its standard window at 2x input and 1.5x output.
// UNVERIFIED-OFFLINE: vendor documentation, not in the model listing; review when prices change.
const LONG_INPUT_MULTIPLIER = 2;
const LONG_OUTPUT_MULTIPLIER = 1.5;

/**
 * The windows a model offers with their prices and the warning to show before a larger one is
 * chosen: the standard one and, on Anthropic's own account, the extended one.
 */
function contextWindowOptions(
  model: ProviderModelInfo,
  provider: TierProvider | undefined,
): ContextWindowOption[] | undefined {
  const { contextWindow: max, pricing } = model;
  const { standard, extended } = contextWindowPlan(
    max,
    provider === "anthropic" ? model.id : undefined,
  );
  if (standard === undefined) return undefined;
  const longPrompt = provider === "anthropic" ? anthropicLongPromptFrom(model.id) : undefined;
  const options: ContextWindowOption[] = [
    {
      tokens: standard,
      inputPricePerMTok: pricing?.input ?? null,
      outputPricePerMTok: pricing?.output ?? null,
      standard: true,
      note:
        longPrompt === undefined
          ? "Standard window at the listed price."
          : `Standard window; a prompt over ${longPrompt} tokens is billed above the listed price.`,
      verified: pricing !== null,
    },
  ];
  if (extended !== undefined)
    options.push({
      tokens: extended,
      inputPricePerMTok: pricing ? pricing.input * LONG_INPUT_MULTIPLIER : null,
      outputPricePerMTok: pricing ? pricing.output * LONG_OUTPUT_MULTIPLIER : null,
      standard: false,
      note: "Long-context window; Anthropic bills the whole request at 2x input and 1.5x output (unverified).",
      verified: false,
      warning: `A request above ${STANDARD_CONTEXT_WINDOW} tokens is billed at about 2x the input and 1.5x the output price (unverified).`,
    });
  return options;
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
  const choice = contextWindowChoice(
    chosen?.[id],
    contextWindowPlan(contextWindow, tiers?.provider === "anthropic" ? id : undefined),
  );
  const options = contextWindowOptions(model, tiers?.provider);
  // Any window above the standard one is billed as the extended one; one at or under it as the standard.
  const chosenOption =
    choice.window === undefined
      ? undefined
      : options?.[choice.window > (options[0]?.tokens ?? 0) ? 1 : 0];
  const tier =
    tiers?.provider === undefined ? undefined : chosenTier(tiers.tuning, tiers.provider, id);
  return {
    ...(tiers?.provider === undefined
      ? {}
      : { tiers: modelTiers(tiers.provider, id).map((entry) => ({ ...entry })) }),
    ...(tier?.tier === undefined ? {} : { chosenTier: tier.tier }),
    ...(tier?.refused === undefined ? {} : { tierRefused: tier.refused }),
    ...(model.releaseDate === undefined ? {} : { releaseDate: model.releaseDate }),
    ...(model.deprecated === true ? { deprecated: true as const } : {}),
    ...(model.source === "built-in" ? { unlisted: true as const } : {}),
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
