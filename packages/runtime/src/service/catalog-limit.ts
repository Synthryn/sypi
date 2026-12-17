import { foldId } from "../providers/_catalogs/match.ts";
import type { ProviderAccounts } from "./provider-accounts.ts";
import { modelTarget } from "./provider-catalogue.ts";

/**
 * The models the public catalogs know for an account's provider that its own listing leaves out,
 * with why; `undefined` when the catalogs are off, say nothing more, or the provider is a router
 * (which reports its own narrowing). Only a listing the provider itself gave counts, ids match the
 * way the catalogs match them, and retired catalog models are not "left out".
 */
export async function catalogLimit(
  accounts: ProviderAccounts,
  credentialId: string,
  listed: readonly { readonly id: string }[],
): Promise<{ notice: string; models: string[] } | undefined> {
  const { provider } = accounts.auth.store.get(credentialId).binding;
  // A ChatGPT plan has no models.dev or OpenRouter bucket of its own: those hold the whole API catalog.
  const sources = accounts.modelSources.filter(
    (source) => source !== "provider" && (provider !== "openai-codex" || source === "pi.dev"),
  );
  const target = modelTarget(provider);
  if (
    target === undefined ||
    sources.length === 0 ||
    provider === "openrouter" ||
    !accounts.listedByProvider(credentialId)
  )
    return undefined;
  const known = await accounts.catalogs.resolve({
    providerId: provider,
    keys: target.catalogs,
    listed: undefined,
    defaultModel: target.defaultModel,
    sources,
    offline: accounts.offline,
  });
  const have = new Set(listed.map((model) => foldId(model.id)));
  const withheld = known
    .filter((model) => model.deprecated !== true && !have.has(foldId(model.id)))
    .map((model) => model.id);
  return known.length > 1 && withheld.length > 0
    ? { notice: `Showing the ${listed.length} models your account lists`, models: withheld }
    : undefined;
}
