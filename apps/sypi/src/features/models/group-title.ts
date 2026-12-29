import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ModelEntry, ModelListing } from "../../runtime/models.ts";
import type { PaletteSource } from "../palette/results.ts";
import { fill } from "../../text/template.ts";

/**
 * What a provider's heading says besides its name: it runs on this machine, or its account lists
 * fewer models than the public catalogs know for it.
 */
export function groupTitle(
  entry: ModelEntry,
  listing: Extract<ModelListing, { ok: true }>,
  config: ModelsConfig,
  provider: string,
): string {
  const limit = listing.narrowed?.find((own) => own.credentialId === entry.credentialId);
  if (limit !== undefined) return limited(limit, config, provider);
  return entry.local === true ? fill(config.groupLocal, { provider }) : provider;
}

const limited = (
  limit: NonNullable<Extract<ModelListing, { ok: true }>["narrowed"]>[number],
  config: ModelsConfig,
  provider: string,
): string =>
  fill(config.groupLimited, {
    provider,
    listed: String(limit.listed),
    total: String(limit.listed + limit.models.length),
  });

/** Why an account lists fewer models than its provider serves, whether or not models are grouped by provider. */
export const limitSource = (
  listing: Extract<ModelListing, { ok: true }>,
  config: ModelsConfig,
): PaletteSource => ({
  id: "limited",
  rowPrefix: "model-limited",
  title: "",
  items: (listing.narrowed ?? []).map((limit) => {
    const name = config.providerNames[limit.providerId] ?? limit.provider;
    return {
      id: limit.credentialId,
      label: name,
      group: limited(limit, config, name),
      icon: "warning" as const,
      description: limit.notice,
      isDisabled: true,
    };
  }),
});

/** A provider whose models could not be listed: its reason, and Retry to ask for them again. */
export const failureSource = (
  failures: Extract<ModelListing, { ok: true }>["failures"],
  config: ModelsConfig,
): PaletteSource => ({
  id: "unavailable",
  rowPrefix: "model-unavailable",
  title: "",
  items: failures.map((failure) => ({
    id: failure.credentialId,
    label: fill(config.failedItem, { provider: failure.provider }),
    group: fill(config.groupFailed, { provider: failure.provider }),
    icon: "warning" as const,
    description: failure.reason,
    alternate: config.retryLabel,
  })),
});
