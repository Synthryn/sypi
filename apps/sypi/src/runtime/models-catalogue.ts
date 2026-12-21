import type {
  ProviderAccountStatus,
  ProviderCatalogueEntry,
  ProviderModelSummary,
} from "../../../../packages/protocol/src/provider-auth-contract.ts";
import type { ModelEntry, ProviderEntry, SignedInAccount, SignInFlow } from "./models.ts";

/**
 * Subscription sign-ins the runtime offers besides the catalogue's hosts. They carry no model list:
 * the account starts on the provider's default and its own listing offers the rest once signed in.
 */
export const SUBSCRIPTIONS: readonly { id: string; label: string }[] = [
  { id: "anthropic", label: "Anthropic subscription" },
  { id: "openai-codex", label: "OpenAI Codex subscription" },
];

/**
 * Second sign-ins of a plan: the browser sign-in needs a browser on this machine, the device code
 * does not; the usual Claude sign-in refreshes every 30 days, the other asks for one year.
 */
export function alternateSignIns(): ProviderEntry[] {
  const alternates = [
    { id: "openai-codex", flow: "device-code", method: "device", name: "device code" },
    { id: "anthropic", flow: "oauth", method: "long-lived", name: "1-year token" },
    { id: "kiro", flow: "device-code", method: "builder", name: "Builder ID", label: "Kiro" },
    { id: "kiro", flow: "device-code", method: "google", name: "Google", label: "Kiro" },
    { id: "kiro", flow: "device-code", method: "github", name: "GitHub", label: "Kiro" },
    { id: "kiro", flow: "device-code", method: "idc", name: "IAM Identity Center", label: "Kiro" },
  ] as const;
  return alternates.flatMap((alternate) => {
    const label =
      "label" in alternate
        ? alternate.label
        : SUBSCRIPTIONS.find((candidate) => candidate.id === alternate.id)?.label;
    return label === undefined
      ? []
      : [
          {
            id: alternate.id,
            flow: alternate.flow,
            method: alternate.method,
            label: `${label} (${alternate.name})`,
            requires: [],
            secretOptional: false,
            modelAfterSignIn: true as const,
            accounts: [],
          },
        ];
  });
}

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
  ...(catalogue.find((entry) => entry.id === account.provider)?.auth === "keyless"
    ? { local: true as const }
    : {}),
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

/** The sign-in entries of the catalogue's hosts: an API key, a login, or both; `accountsOf` names each one's accounts. */
export function catalogueProviders(
  catalogue: readonly ProviderCatalogueEntry[],
  accountsOf: (id: string, billing: ProviderAccountStatus["billing"]) => SignedInAccount[],
): ProviderEntry[] {
  const providers: ProviderEntry[] = [];
  for (const entry of catalogue) {
    // Only the disclosures meant for the person at sign-in; the rest of the quirks are docs.
    const notes = entry.quirks.filter((quirk) => /^(?:WARNING|HINT): /u.test(quirk));
    const base = {
      id: entry.id,
      requires: entry.requires ?? [],
      ...(entry.models === undefined ? {} : { models: entry.models }),
      ...(notes.length > 0 ? { notes } : {}),
      ...(entry.routable ? {} : { refusal: entry.refusal ?? "not available yet" }),
    };
    if (entry.auth !== "login") {
      providers.push({
        ...base,
        flow: FLOW_OF[entry.auth],
        label: entry.label,
        secretOptional: entry.auth === "keyless" || entry.auth === "optional-key",
        accounts: accountsOf(entry.id, "API billing"),
      });
    }
    if (entry.login !== undefined) {
      providers.push({
        ...base,
        flow: loginFlow(entry.login),
        label: entry.auth === "login" ? entry.label : `${entry.label} subscription`,
        secretOptional: false,
        accounts: accountsOf(entry.id, "subscription"),
      });
    }
  }
  return providers;
}
