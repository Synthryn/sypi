import type { ChildModelRef } from "../../../../protocol/src/child-work-contract.ts";
import { providerFamily } from "../../providers/_shared/model-controls.ts";
import {
  accountPool,
  mainChain,
  quotaAllows,
  type ModelFallbackPolicy,
  type PoolBinding,
} from "../../sessions/provider-fallback.ts";
import { providerBindingForReferences } from "./provider-binding.ts";
import type { PrivateRuntimeProvider } from "./types.ts";

/** The chain a main-session turn on `p` follows. */
export const modelChain = (policy: ModelFallbackPolicy, p: PrivateRuntimeProvider) =>
  mainChain(policy, { family: providerFamily(p), model: p.selection.model });

/**
 * Account routing for one failed turn: the other accounts of the model that failed (tried before
 * the chain) and the check every candidate, pooled or chained, must pass: its binding exists and,
 * with a quota policy, routing allows it. Without a quota policy nothing is added.
 */
export function accountRouting(
  policy: ModelFallbackPolicy,
  providers: readonly PrivateRuntimeProvider[],
  failed: ChildModelRef,
): { readonly pool: readonly ChildModelRef[]; readonly allows: (ref: ChildModelRef) => boolean } {
  const { quota } = policy;
  const bound = (ref: ChildModelRef) =>
    providerBindingForReferences(ref.credentialReference, ref.modelReference, providers) !==
    undefined;
  if (!quota) return { pool: [], allows: bound };
  const bindings: PoolBinding[] = providers.map((p) => ({
    credentialReference: p.credentialReference,
    modelReference: p.modelReference,
    family: providerFamily(p),
    model: p.selection.model,
    windows: p.subscriptionUsage?.()?.windows ?? [],
  }));
  return {
    pool: accountPool(quota, failed, bindings),
    allows: (ref) => {
      if (!bound(ref)) return false;
      const found = bindings.find(
        (b) =>
          b.credentialReference === ref.credentialReference &&
          b.modelReference === ref.modelReference,
      );
      return found === undefined || quotaAllows(quota, found);
    },
  };
}
