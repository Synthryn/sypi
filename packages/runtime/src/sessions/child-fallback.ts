import type {
  ChildFallbackNote,
  ChildModelRef,
  ChildRoleBinding,
  ChildServedModel,
} from "../../../protocol/src/child-work-contract.ts";

/** What an attempt reports; only a classified provider failure lets the chain move on. */
export interface AttemptOutcome {
  readonly outcome: string;
  readonly failure?: "provider-error" | "rate-limit";
}

interface ChainResult<O extends AttemptOutcome> {
  /** The last attempt that ran; `undefined` when no model of the chain could even start. */
  readonly outcome: O | undefined;
  readonly served: ChildServedModel;
}

export const keyOf = (role: ChildModelRef) =>
  `${role.credentialReference}\u0000${role.modelReference}`;

/**
 * Runs a role's own model, then each fallback in order, until one is not passed over. A model is
 * passed over when its binding is unavailable (`validate` throws) or when its attempt failed with a
 * provider error or limit. A stopped run, any other failure and success end the chain.
 */
export async function runChain<O extends AttemptOutcome>(input: {
  readonly role: ChildRoleBinding;
  readonly fallbacks: readonly ChildModelRef[];
  readonly signal: AbortSignal;
  readonly validate?: (role: ChildRoleBinding) => void;
  /** Called before each model that follows a passed-over one, with the models passed over so far. */
  readonly onFallback?: (model: string, passedOver: readonly ChildFallbackNote[]) => Promise<void>;
  /**
   * Hands over a model chosen mid-run, once, to run in place of the next candidate. It must only be
   * consumed when `tried` says the pick has not run yet; otherwise it returns `undefined`.
   */
  readonly take?: (
    base: ChildRoleBinding,
    tried: (role: ChildRoleBinding) => boolean,
  ) => ChildRoleBinding | undefined;
  readonly attempt: (role: ChildRoleBinding) => Promise<O>;
}): Promise<ChainResult<O>> {
  const chain = [input.role, ...input.fallbacks.map((step) => ({ ...input.role, ...step }))];
  const passedOver: ChildFallbackNote[] = [];
  // A binding is a credential and a model: the same model on another credential is a new attempt.
  const attempted = new Set<string>();
  let ran: { outcome: O; model: string } | undefined;
  // Notes recorded before the model that finally served: its own failed attempt is not one of them.
  let before = 0;
  for (const base of chain) {
    const candidate = input.take?.(base, (picked) => attempted.has(keyOf(picked))) ?? base;
    const model = candidate.modelReference;
    // A binding that already failed is not retried further down the chain.
    if (attempted.has(keyOf(candidate))) continue;
    try {
      input.validate?.(candidate);
    } catch {
      attempted.add(keyOf(candidate));
      passedOver.push({ model, reason: "unavailable" });
      continue;
    }
    if (passedOver.length > 0) await input.onFallback?.(model, passedOver);
    const outcome = await input.attempt(candidate);
    ran = { outcome, model };
    before = passedOver.length;
    if (outcome.outcome !== "failed" || outcome.failure === undefined || input.signal.aborted)
      break;
    attempted.add(keyOf(candidate));
    passedOver.push({ model, reason: outcome.failure });
  }
  return {
    outcome: ran?.outcome,
    served: {
      model: ran?.model ?? null,
      fellBackFrom: passedOver.slice(0, ran ? before : undefined),
    },
  };
}
