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
  const limit = listing.narrowed?.find((own) => own.provider === entry.providerLabel);
  if (limit !== undefined) {
    const listed = listing.models.filter((own) => own.providerLabel === entry.providerLabel).length;
    return fill(config.groupLimited, {
      provider,
      listed: String(listed),
      total: String(listed + limit.models.length),
    });
  }
  return entry.local === true ? fill(config.groupLocal, { provider }) : provider;
}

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
    label: failure.provider,
    group: fill(config.groupFailed, { provider: failure.provider }),
    icon: "warning" as const,
    description: failure.reason,
    shortcut: config.retryLabel,
  })),
});
