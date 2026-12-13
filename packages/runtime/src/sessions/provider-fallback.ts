import type { ChildModelRef } from "../../../protocol/src/child-work-contract.ts";
import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import { keyOf } from "./child-fallback.ts";

/** Which failures move a turn to the next model of the chain. */
export type FallbackTrigger = "all" | "rate-limit" | "unavailable";
export type FallbackCause = "rate-limit" | "unavailable";

export interface ModelFallbackPolicy {
  readonly chain: readonly ChildModelRef[];
  /** `next-turn` goes back to the chosen model with the next message; `stay` keeps the one that answered. */
  readonly revert: "next-turn" | "stay";
  readonly on: FallbackTrigger;
  /** A role's own chain; a role without one follows `chain`. */
  /** Account routing: other accounts of the failing model are tried first, within these rules. */
  readonly quota?: QuotaPolicy;
  readonly roleChains?: Readonly<Partial<Record<ModelRole, readonly ChildModelRef[]>>>;
  /** A chosen model's own chain, keyed `family/model` or `family/*`; the main session follows it before `chain`. */
  readonly modelChains?: Readonly<Record<string, readonly ChildModelRef[]>>;
  /** Context promotion: the model one turn is sent to when the chosen one's context overflows, keyed `family/model` or `family/*`. */
  readonly promotion?: { readonly targets: Readonly<Record<string, ChildModelRef>> };
  /** Roles kept on a local server: no own-model fallback and no shared chain, only their own `roleChains` entry. */
  readonly localRoles?: readonly ModelRole[];
  /** Lets a local-only role use a Custom endpoint beyond loopback (a confirmed https host). */
  readonly localAllowRemote?: boolean;
}

export interface AccountQuota {
  readonly credentialReference: string;
  readonly priority: number;
  readonly reservePct?: number;
  readonly disabled: boolean;
}
export interface QuotaPolicy {
  readonly reservePct: number;
  readonly accounts: readonly AccountQuota[];
  /** `headroom`: each turn runs on the best account of the profile's model instead of its pinned one. */
  readonly select?: "headroom";
}

/** A signed-in binding as account routing sees it. */
export interface PoolBinding extends ChildModelRef {
  readonly family: string;
  readonly model: string;
  readonly windows: readonly { name?: string; usedPercent: number | null; resetsAt: string }[];
}

/** Whether routing may send a request to `binding`: not disabled, and no live window within the reserve of its limit. */
export function quotaAllows(quota: QuotaPolicy, binding: PoolBinding, now = Date.now()): boolean {
  const own = quota.accounts.find((a) => a.credentialReference === binding.credentialReference);
  if (own?.disabled) return false;
  const left = 100 - (own?.reservePct ?? quota.reservePct);
  return !binding.windows.some(
    (w) => w.usedPercent !== null && w.usedPercent >= left && Date.parse(w.resetsAt) > now,
  );
}

/** A short window this full counts as hot: an account in it ranks behind every cooler one. */
const HOT_PCT = 85;
const SHORT = ["five-hour", "primary"];
const WEEKLY = ["seven-day", "secondary"];

/** The highest used percent among the live windows named `names`; undefined when none is measured. */
function usedIn(b: PoolBinding, names: readonly string[], now: number): number | undefined {
  const used = b.windows
    .filter(
      (w) =>
        w.name !== undefined &&
        names.includes(w.name) &&
        w.usedPercent !== null &&
        Date.parse(w.resetsAt) > now,
    )
    .map((w) => w.usedPercent as number);
  return used.length === 0 ? undefined : Math.max(...used);
}

/** Whether `binding` may keep or take a turn: routing allows it and its short window is not hot. */
export const accountHealthy = (quota: QuotaPolicy, binding: PoolBinding, now = Date.now()) =>
  quotaAllows(quota, binding, now) && (usedIn(binding, SHORT, now) ?? 0) < HOT_PCT;

/**
 * The accounts a turn may run on, best first: cool short window, then the user's priority, measured
 * before unmeasured, lowest weekly then short usage; listing order breaks ties. Accounts routing
 * does not allow are left out.
 */
export function rankAccounts(
  quota: QuotaPolicy,
  bindings: readonly PoolBinding[],
  now = Date.now(),
): readonly PoolBinding[] {
  const priority = (b: PoolBinding) =>
    quota.accounts.find((a) => a.credentialReference === b.credentialReference)?.priority ?? 0;
  const keyed = bindings
    .filter((b) => quotaAllows(quota, b, now))
    .map((b, index) => {
      const short = usedIn(b, SHORT, now);
      const weekly = usedIn(b, WEEKLY, now);
      const measured = short !== undefined || weekly !== undefined;
      return {
        b,
        index,
        hot: (short ?? 0) >= HOT_PCT,
        measured,
        weekly: weekly ?? 0,
        short: short ?? 0,
      };
    });
  return keyed
    .toSorted(
      (x, y) =>
        Number(x.hot) - Number(y.hot) ||
        priority(x.b) - priority(y.b) ||
        Number(!x.measured) - Number(!y.measured) ||
        x.weekly - y.weekly ||
        x.short - y.short ||
        x.index - y.index,
    )
    .map((k) => k.b);
}

/** The other accounts serving the model that failed, best priority first (a stable sort keeps listing order within one). */
export function accountPool(
  quota: QuotaPolicy,
  failed: ChildModelRef,
  bindings: readonly PoolBinding[],
): readonly ChildModelRef[] {
  const home = bindings.find(
    (b) =>
      b.credentialReference === failed.credentialReference &&
      b.modelReference === failed.modelReference,
  );
  const priority = (b: PoolBinding) =>
    quota.accounts.find((a) => a.credentialReference === b.credentialReference)?.priority ?? 0;
  return home
    ? bindings
        .filter(
          (b) =>
            b.family === home.family &&
            b.model === home.model &&
            b.credentialReference !== home.credentialReference,
        )
        .toSorted((a, b) => priority(a) - priority(b))
        .map(({ credentialReference, modelReference }) => ({ credentialReference, modelReference }))
    : [];
}

/** Whether `role` stays on a local server. */
export const isLocalRole = (policy: ModelFallbackPolicy, role: ModelRole | undefined): boolean =>
  role !== undefined && policy.localRoles?.includes(role) === true;

/** Whether a local-only role may use `provider`: a Custom endpoint on loopback, or an https host when the user allowed more. */
export function localRoleMayUse(
  policy: ModelFallbackPolicy,
  provider: {
    readonly kind?: string;
    readonly service?: string;
    readonly local?: { readonly endpoint: string };
  },
): boolean {
  if (provider.kind !== "chat-completions" || provider.service !== "local" || !provider.local)
    return false;
  const { protocol, hostname } = new URL(provider.local.endpoint);
  const loopback = protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(hostname);
  return loopback || (policy.localAllowRemote === true && protocol === "https:");
}

/** The models a request on `role` moves to when its own model fails; a local-only role never follows the shared chain. */
export const chainFor = (
  policy: ModelFallbackPolicy,
  role: ModelRole | undefined,
): readonly ChildModelRef[] =>
  (role && policy.roleChains?.[role]) || (isLocalRole(policy, role) ? [] : policy.chain);

/** The chain a main-session turn on `primary` follows: its exact `family/model` entry, else `family/*`, else the shared chain. */
export const mainChain = (
  policy: ModelFallbackPolicy,
  primary: { readonly family: string; readonly model: string },
): readonly ChildModelRef[] =>
  policy.modelChains?.[`${primary.family}/${primary.model}`] ||
  policy.modelChains?.[`${primary.family}/*`] ||
  policy.chain;

/** The model a turn on `primary` is promoted to on an overflow: its exact `family/model` entry, else `family/*`. */
export const promotionTarget = (
  policy: ModelFallbackPolicy,
  primary: { readonly family: string; readonly model: string },
): ChildModelRef | undefined =>
  policy.promotion?.targets[`${primary.family}/${primary.model}`] ??
  policy.promotion?.targets[`${primary.family}/*`];

export const NO_FALLBACK: ModelFallbackPolicy = { chain: [], revert: "next-turn", on: "all" };

/** A turn sent again on `ref` because the models in `tried` failed before replying. */
export interface FallbackRun {
  /** The resend's own submission; a run whose resend never started matches nothing and is replaced by the session's next one. */
  readonly submissionId: string;
  /** The policy of the turn that failed: the resend and the turns after it follow it, not a later edit. */
  readonly policy: ModelFallbackPolicy;
  readonly ref: ChildModelRef;
  readonly tried: ReadonlySet<string>;
  readonly from: string;
  /** `context-overflow`: sent again on a larger-window model instead of compacting; such a turn is never promoted again. */
  readonly cause: FallbackCause | "context-overflow";
}

export interface ModelFallbackState {
  policy: ModelFallbackPolicy;
  /** What each turn was admitted under. */
  readonly admitted: WeakMap<object, AdmittedFallback>;
  /** Per session, the turn waiting to be sent again. */
  readonly runs: Map<string, FallbackRun>;
  /** Per session, the model that answered in place of `primary` while `revert` is `stay`. */
  readonly holds: Map<string, { readonly primary: string; readonly ref: ChildModelRef }>;
}

export const newFallbackState = (): ModelFallbackState => ({
  policy: NO_FALLBACK,
  admitted: new WeakMap(),
  runs: new Map(),
  holds: new Map(),
});

/** The chain policy and the client selection in force when a turn was admitted; later edits change neither. */
export interface AdmittedFallback {
  readonly policy: ModelFallbackPolicy;
  readonly selection: string;
}

/** Captures `admission` once; `selection` is the token it is admitted under. */
export function admittedFallback(
  state: ModelFallbackState,
  admission: object,
  selection: string,
): AdmittedFallback {
  let captured = state.admitted.get(admission);
  if (captured === undefined) {
    captured = { policy: state.policy, selection };
    state.admitted.set(admission, captured);
  }
  return captured;
}

/**
 * What a request that failed before any reply says about the cause, when the chain may act on it.
 * A refused credential, a bad request and a connection that may have carried the request are the
 * person's to handle, not a reason to try another model.
 */
export function fallbackCause(
  failed: { readonly status: number | undefined; readonly unreachable: boolean },
  on: FallbackTrigger,
): FallbackCause | undefined {
  const { status } = failed;
  const cause: FallbackCause | undefined =
    status === 429 || status === 402
      ? "rate-limit"
      : failed.unreachable ||
          (status !== undefined && (status === 404 || status === 408 || status >= 500))
        ? "unavailable"
        : undefined;
  return cause !== undefined && (on === "all" || on === cause) ? cause : undefined;
}

/** The first model of the chain not yet tried whose binding the runtime still has. */
export const nextFallback = (
  policy: ModelFallbackPolicy,
  tried: ReadonlySet<string>,
  available: (ref: ChildModelRef) => boolean,
  pool: readonly ChildModelRef[] = [],
): ChildModelRef | undefined =>
  [...pool, ...policy.chain].find((ref) => !tried.has(keyOf(ref)) && available(ref));
