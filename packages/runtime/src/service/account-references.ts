import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CredentialIdentity, CredentialRecord } from "../providers/_shared/credentials.ts";

/** The name a saved choice keeps for one account on one model, with these account settings. */
export function accountModelReference(identity: CredentialIdentity): string {
  return `${identity.id}:${createHash("sha256").update(JSON.stringify(identity.binding)).digest("hex").slice(0, 24)}`;
}

/**
 * Each account as it was on the models it has since left: a saved choice names one of those, so
 * moving an account to another model must not take it away. Only the model may differ; a binding
 * from before a new sign-in's settings stays gone.
 */
export function earlierBindings(
  records: readonly CredentialRecord[],
  identities: readonly CredentialIdentity[],
): CredentialRecord[] {
  return identities.flatMap(({ id, binding }) => {
    const record = records.find((candidate) => candidate.id === id);
    return record !== undefined &&
      record.binding.model !== binding.model &&
      isDeepStrictEqual({ ...record.binding, model: binding.model }, binding)
      ? [{ ...record, binding }]
      : [];
  });
}
