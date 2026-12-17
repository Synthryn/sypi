import type { ModelListing } from "../../runtime/models.ts";

type Listed = Extract<ModelListing, { ok: true }>;

/** `listing` with the account `credentialId`'s models, failure and narrowing replaced by `again`. */
export function relisted(listing: Listed, credentialId: string, again: Listed): Listed {
  const own = (entry: { credentialId: string }) => entry.credentialId === credentialId;
  const limits = [
    ...(listing.narrowed ?? []).filter((limit) => limit.credentialId !== credentialId),
    ...(again.narrowed ?? []),
  ];
  return {
    ...listing,
    models: [...listing.models.filter((model) => !own(model)), ...again.models],
    failures: [...listing.failures.filter((failure) => !own(failure)), ...again.failures],
    ...(limits.length === 0 ? {} : { narrowed: limits }),
  };
}
