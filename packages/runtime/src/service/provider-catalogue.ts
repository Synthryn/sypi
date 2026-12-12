import type { CatalogKeys } from "../providers/_catalogs/index.ts";
import { ANTHROPIC_PLAN_MODEL } from "../providers/anthropic/models.ts";
import { CODEX_PLAN_MODEL } from "../providers/openai/models.ts";
import { OPENROUTER_DEFAULT_MODEL } from "../providers/openrouter/models.ts";
import type { ProviderCatalogueEntry } from "../../../protocol/src/provider-auth-contract.ts";
import { customChatProviders, customNativeProviders } from "../providers/custom-file/state.ts";
import {
  AGENT_PROVIDERS,
  CHAT_PROVIDERS,
  NATIVE_PROVIDERS,
  chatProvider,
  nativeProvider,
} from "../providers/registry.ts";
import { HAND_WRITTEN_ENTRIES } from "./hand-written-providers.ts";

/** The default model a sign-in can start from, as the catalogue carries them; none leaves the field out. */
const startingModels = (defaultModel: string): Pick<ProviderCatalogueEntry, "models"> =>
  defaultModel === "" ? {} : { models: [{ id: defaultModel, name: defaultModel }] };

export function listCatalogue(notices: readonly string[]): ProviderCatalogueEntry[] {
  const chat = [...CHAT_PROVIDERS, ...customChatProviders()].map(
    (provider): ProviderCatalogueEntry => ({
      id: provider.id,
      label: provider.label,
      auth:
        provider.auth.key === "required"
          ? "api-key"
          : provider.auth.key === "optional"
            ? "optional-key"
            : "keyless",
      envKeys: [...provider.auth.envKeys],
      status: provider.status,
      quirks: [...provider.quirks],
      routable: true,
      ...(provider.login === undefined ? {} : { login: provider.login }),
      ...(provider.requires.length === 0 ? {} : { requires: [...provider.requires] }),
      ...startingModels(provider.defaultModel),
    }),
  );
  const native = [...NATIVE_PROVIDERS, ...customNativeProviders()].map(
    (provider): ProviderCatalogueEntry => ({
      id: provider.id,
      label: provider.label,
      auth:
        provider.auth.key === "cloud"
          ? "cloud"
          : provider.auth.key === "login"
            ? "login"
            : "api-key",
      envKeys: [...provider.auth.envKeys],
      status: provider.status,
      quirks: [...provider.quirks],
      routable: true,
      ...(provider.login === undefined ? {} : { login: provider.login }),
      ...(provider.requires.length === 0 ? {} : { requires: [...provider.requires] }),
      ...startingModels(provider.defaultModel),
    }),
  );
  const agents = AGENT_PROVIDERS.map(
    (provider): ProviderCatalogueEntry => ({
      id: provider.id,
      label: provider.label,
      auth: "login",
      envKeys: [],
      status: provider.status,
      quirks: [...notices, ...provider.quirks],
      routable: true,
      login: "agent",
    }),
  );
  return [...chat, ...native, ...agents, ...HAND_WRITTEN_ENTRIES];
}

/** What the catalogs need to know about a provider; agent-run providers have no catalog entry. */
export function modelTarget(
  provider: string,
): { defaultModel: string; catalogs: CatalogKeys | undefined; family: string } | undefined {
  if (provider === "anthropic") return { ...ANTHROPIC_PLAN_MODEL, family: "messages" };
  if (provider === "openai-codex") return { ...CODEX_PLAN_MODEL, family: "openai-codex" };
  if (provider === "openrouter")
    return {
      defaultModel: OPENROUTER_DEFAULT_MODEL,
      catalogs: { "models.dev": null, "pi.dev": null, openrouter: null },
      family: "openrouter",
    };
  const descriptor = chatProvider(provider) ?? nativeProvider(provider);
  if (descriptor === undefined) return undefined;
  return {
    defaultModel: descriptor.defaultModel,
    catalogs: descriptor.catalogs,
    family: chatProvider(provider)?.options?.service ?? nativeProvider(provider)?.wire ?? provider,
  };
}
