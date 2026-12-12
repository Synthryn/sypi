import type {
  ProviderAccountStatus,
  ProviderCatalogueEntry,
  ProviderModelSummary,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import type { ModelEntry, SignInFlow } from "./models.ts";

/** Subscription sign-ins the runtime offers besides the catalogue's hosts. */
export const SUBSCRIPTIONS: readonly {
  id: string;
  label: string;
  models: readonly { id: string; name: string }[];
}[] = [
  {
    id: "anthropic",
    label: "Anthropic subscription",
    models: [
      { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
      { id: "claude-opus-4-6", name: "Claude Opus 4.6" },
      { id: "claude-opus-4-5", name: "Claude Opus 4.5" },
      { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
    ],
  },
  {
    id: "openai-codex",
    label: "OpenAI Codex subscription",
    models: [
      { id: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
      { id: "gpt-5.2-codex", name: "GPT-5.2 Codex" },
      { id: "gpt-5.2", name: "GPT-5.2" },
    ],
  },
];

export const FLOW_OF: Record<Exclude<ProviderCatalogueEntry["auth"], "login">, SignInFlow> = {
  "api-key": "api-key",
  "optional-key": "api-key",
  keyless: "keyless",
  cloud: "cloud",
};

/** The sheet's flow for a provider's sign-in: a code typed at a URL, or a browser round trip. */
export const loginFlow = (login: NonNullable<ProviderCatalogueEntry["login"]>): SignInFlow =>
  login === "device-code" ? "device-code" : login === "agent" ? "agent" : "oauth";

export const providerLabel = (
  catalogue: readonly ProviderCatalogueEntry[],
  id: string,
  billing: ProviderAccountStatus["billing"],
): string =>
  SUBSCRIPTIONS.find((entry) => entry.id === id)?.label ??
  `${catalogue.find((entry) => entry.id === id)?.label ?? id}${
    billing === "subscription" ? " subscription" : ""
  }`;

export const entryOf = (
  account: ProviderAccountStatus,
  model: ProviderModelSummary,
  catalogue: readonly ProviderCatalogueEntry[],
): ModelEntry => ({
  key: `${account.id}/${model.id}`,
  credentialId: account.id,
  provider: account.provider,
  providerLabel: providerLabel(catalogue, account.provider, account.billing),
  billing: account.billing,
  model: model.id,
  name: model.name,
  contextWindow: model.contextWindow,
  maxOutputTokens: model.maxOutputTokens,
  tools: model.tools,
  vision: model.vision,
  efforts: model.reasoning?.efforts ?? [],
  thinking: model.reasoning?.thinking ?? [],
  ...(model.reasoning?.budget === undefined ? {} : { budget: model.reasoning.budget }),
  pricing: model.pricing,
  ...(model.releaseDate === undefined ? {} : { releaseDate: model.releaseDate }),
  ...(model.deprecated === true ? { deprecated: true as const } : {}),
  ...(model.unlisted === true ? { unlisted: true as const } : {}),
  ...(model.contextWindowOptions === undefined
    ? {}
    : { contextWindowOptions: model.contextWindowOptions }),
  ...(model.contextWindowWarning === undefined
    ? {}
    : { contextWindowWarning: model.contextWindowWarning }),
  ...(model.chosenContextWindow === undefined
    ? {}
    : { chosenContextWindow: model.chosenContextWindow }),
  ...(model.fullWindowInputUsd === undefined
    ? {}
    : { fullWindowInputUsd: model.fullWindowInputUsd }),
  ...(model.contextWindowRefused === undefined
    ? {}
    : { contextWindowRefused: model.contextWindowRefused }),
  ...(model.tiers === undefined ? {} : { tiers: model.tiers }),
  ...(model.chosenTier === undefined ? {} : { chosenTier: model.chosenTier }),
  ...(model.tierRefused === undefined ? {} : { tierRefused: model.tierRefused }),
});

/** What is known of a model the provider's own listing did not mention. */
export const boundModel = (id: string): ProviderModelSummary => ({
  id,
  name: id,
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  reasoning: null,
  pricing: null,
});
