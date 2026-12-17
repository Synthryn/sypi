import type { ProviderAccounts } from "./provider-accounts.ts";
import { modelTarget } from "./provider-catalogue.ts";

/**
 * The models the public catalogs know for an account's provider that its own listing leaves out,
 * with why; `undefined` when the catalogs are off, say nothing more, or the provider is a router
 * (which reports its own narrowing).
 */
export async function catalogLimit(
  accounts: ProviderAccounts,
  credentialId: string,
  listed: readonly { readonly id: string }[],
): Promise<{ notice: string; models: string[] } | undefined> {
  const { provider } = accounts.auth.store.get(credentialId).binding;
  const sources = accounts.modelSources.filter((source) => source !== "provider");
  const target = modelTarget(provider);
  if (target === undefined || sources.length === 0 || provider === "openrouter") return undefined;
  const known = await accounts.catalogs.resolve({
    providerId: provider,
    keys: target.catalogs,
    listed: undefined,
    defaultModel: target.defaultModel,
    sources,
    offline: accounts.offline,
  });
  const have = new Set(listed.map((model) => model.id));
  const withheld = known.map((model) => model.id).filter((id) => !have.has(id));
  return known.length > 1 && withheld.length > 0
    ? { notice: `Showing the ${listed.length} models your account lists`, models: withheld }
    : undefined;
}
