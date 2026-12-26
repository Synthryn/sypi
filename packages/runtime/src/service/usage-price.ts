import { chatProvider } from "../providers/registry.ts";
import { estimateCost, type Pricing } from "../usage/estimate-cost.ts";
import { neutralCounts, type UsageObservation } from "../usage/reported.ts";
import type { PrivateRuntimeProvider } from "./application/types.ts";
import { modelTarget } from "./provider-catalogue.ts";
import type { ProviderAccounts } from "./provider-accounts.ts";

/** Providers that sell a plan even for a key: there is no per-token price to estimate. */
const PLAN_PROVIDERS: ReadonlySet<string> = new Set([
  "github-copilot",
  "kimi-code",
  "minimax",
  "zai",
]);

/** The listed price of `model` from what is already known locally; never asks the network. */
export async function priceOf(
  accounts: Pick<ProviderAccounts, "prices" | "catalogs" | "modelSources">,
  provider: string,
  model: string,
): Promise<Pricing | undefined> {
  const listed = accounts.prices.get(`${provider}\0${model}`);
  if (listed !== undefined) return listed;
  const target = modelTarget(provider);
  const models =
    target === undefined
      ? chatProvider(provider)?.declared
      : await accounts.catalogs.resolve({
          providerId: provider,
          keys: target.catalogs,
          listed: undefined,
          defaultModel: target.defaultModel,
          sources: accounts.modelSources,
          offline: true,
        });
  return models?.find((entry) => entry.id === model)?.pricing ?? undefined;
}

/** The price this binding pays per token; `undefined` for plan and sign-in accounts. */
async function meteredPrice(
  accounts: ProviderAccounts,
  provider: PrivateRuntimeProvider,
): Promise<Pricing | undefined> {
  const { providerId, selection } = provider;
  if (providerId === undefined || PLAN_PROVIDERS.has(providerId)) return undefined;
  const saved = accounts.auth.store.identities().find(({ id }) => id === selection.accountId);
  if (saved !== undefined) {
    if (saved.binding.kind === "acp") return undefined;
    if ((await accounts.auth.credential(saved.id)).secret.type === "oauth") return undefined;
  }
  return await priceOf(accounts, providerId, selection.model);
}

/** `record`, with the estimated cost added to each call the provider states no cost for. */
export async function pricedUsage(
  ctx: {
    readonly accounts: ProviderAccounts;
    readonly requestTuning?: { readonly cacheRetention?: string | undefined } | undefined;
  },
  provider: PrivateRuntimeProvider,
  record: (observation: UsageObservation) => void,
): Promise<(observation: UsageObservation) => void> {
  // An unreadable account or catalog leaves the cost unknown; it must not stop the turn.
  const price = await meteredPrice(ctx.accounts, provider).catch(() => undefined);
  if (price === undefined) return record;
  const oneHour = ctx.requestTuning?.cacheRetention === "long";
  return (observation) => {
    const { call } = observation;
    const cost =
      typeof call.costUsd === "number" ? null : estimateCost(neutralCounts(call), price, oneHour);
    record(
      cost === null ? observation : { ...observation, call: { ...call, estimatedCostUsd: cost } },
    );
  };
}
