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
  readonly roleChains?: Readonly<Partial<Record<ModelRole, readonly ChildModelRef[]>>>;
}

/** The models a request on `role` moves to when its own model fails. */
export const chainFor = (
  policy: ModelFallbackPolicy,
  role: ModelRole | undefined,
): readonly ChildModelRef[] => (role && policy.roleChains?.[role]) || policy.chain;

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
  readonly cause: FallbackCause;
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
): ChildModelRef | undefined =>
  policy.chain.find((ref) => !tried.has(keyOf(ref)) && available(ref));
