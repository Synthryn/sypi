import type { ChildModelRef } from "../../../../protocol/src/child-work-contract.ts";
import { providerFamily, withModelControls } from "../../providers/_shared/model-controls.ts";
import type { ResolvedProfile } from "../../profiles/resolve.ts";
import {
  accountHealthy,
  accountPool,
  mainChain,
  quotaAllows,
  rankAccounts,
  type ModelFallbackPolicy,
  type PoolBinding,
  type QuotaPolicy,
} from "../../sessions/provider-fallback.ts";
import { providerBindingForReferences } from "./provider-binding.ts";
import type { PrivateRuntimeProvider } from "./types.ts";

const binding = (p: PrivateRuntimeProvider): PoolBinding => ({
  credentialReference: p.credentialReference,
  modelReference: p.modelReference,
  family: providerFamily(p),
  model: p.selection.model,
  windows: p.subscriptionUsage?.()?.windows ?? [],
});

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
  const bindings = providers.map(binding);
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

/** Remembers which account a conversation runs on, so a turn is never moved for being merely less loaded. */
export class AccountAffinity {
  readonly #pins = new Map<string, string>();
  readonly #capacity: number;
  constructor(capacity = 256) {
    this.#capacity = capacity;
  }
  /** The pin without marking it recently used. */
  peek(key: string): string | undefined {
    return this.#pins.get(key);
  }
  get(key: string): string | undefined {
    const pin = this.#pins.get(key);
    if (pin !== undefined) {
      this.#pins.delete(key);
      this.#pins.set(key, pin);
    }
    return pin;
  }
  set(key: string, credentialReference: string): void {
    this.#pins.delete(key);
    this.#pins.set(key, credentialReference);
    if (this.#pins.size > this.#capacity)
      this.#pins.delete(this.#pins.keys().next().value as string);
  }
  delete(key: string): void {
    this.#pins.delete(key);
  }
}

/**
 * The account a turn of `own`'s model runs on under `models.accountSelection = headroom`: the one it
 * is already on while that stays healthy, else the best-ranked account of the same family and model.
 * With none allowed, `own` stays (the pause and failover machinery handle it). A `peek` only reads
 * the pin: it answers as the turn would but remembers nothing.
 */
export function pickAccount(
  quota: QuotaPolicy,
  providers: readonly PrivateRuntimeProvider[],
  own: PrivateRuntimeProvider,
  key: string,
  affinity: AccountAffinity,
  now = Date.now(),
  peek = false,
): PrivateRuntimeProvider {
  const family = providerFamily(own);
  const siblings = providers.filter(
    (p) => providerFamily(p) === family && p.selection.model === own.selection.model,
  );
  const pool = siblings.some((p) => p.credentialReference === own.credentialReference)
    ? siblings
    : [own, ...siblings];
  const bindings = pool.map((p) => binding(p));
  const pinned = peek ? affinity.peek(key) : affinity.get(key);
  const kept = bindings.find((b) => b.credentialReference === pinned);
  const best =
    kept && accountHealthy(quota, kept, now) ? kept : rankAccounts(quota, bindings, now)[0];
  if (best === undefined) {
    if (!peek) affinity.delete(key);
    return own;
  }
  if (!peek) affinity.set(key, best.credentialReference);
  return best.credentialReference === own.credentialReference &&
    best.modelReference === own.modelReference
    ? own
    : (pool[bindings.indexOf(best)] as PrivateRuntimeProvider);
}

/**
 * The provider a turn runs on: `routed`, moved to its best account when the policy selects by
 * headroom. Only the profile's own binding moves: a role's pinned model, a profile pinned to an
 * extension binding and the default `pinned` setting all keep `routed` as it is. The profile's
 * model controls are laid over the account the turn moves to; an account that refuses them (its model
 * record offers other options) leaves the turn on `routed`. A `peek` writes no affinity.
 */
export function accountForTurn(
  policy: ModelFallbackPolicy,
  providers: readonly PrivateRuntimeProvider[],
  profile: ResolvedProfile,
  own: PrivateRuntimeProvider | undefined,
  routed: PrivateRuntimeProvider | undefined,
  affinity: AccountAffinity,
  affinityKey: string = profile.profileId,
  peek = false,
): PrivateRuntimeProvider | undefined {
  const { quota } = policy;
  const references = profile.sections.authReferences.values;
  if (
    routed === undefined ||
    routed !== own ||
    quota?.select !== "headroom" ||
    references["providerChoice"] !== undefined
  )
    return routed;
  const picked = pickAccount(quota, providers, routed, affinityKey, affinity, Date.now(), peek);
  const controls = references["modelControls"];
  if (picked === routed || typeof controls !== "string") return picked;
  try {
    return withModelControls(picked, JSON.parse(controls));
  } catch {
    return routed;
  }
}
