import type {
  ChildFallbackNote,
  ChildModelRef,
  ChildRoleBinding,
  ChildServedModel,
} from "../../../protocol/src/child-work-contract.ts";
import type { ClientSubmitResult } from "./client-submit.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;

/** The same admission, with the provider binding of `role` in place of the one it was admitted with. */
export function withChildModel(admitted: Admitted, role: ChildRoleBinding): Admitted {
  const { profile } = admitted.admission;
  const { sections } = profile.profile;
  return {
    ...admitted,
    admission: {
      ...admitted.admission,
      profile: {
        ...profile,
        profile: {
          ...profile.profile,
          sections: {
            ...sections,
            authReferences: {
              ...sections.authReferences,
              values: {
                ...sections.authReferences.values,
                credentialReference: role.credentialReference,
                modelReference: role.modelReference,
              },
            },
          },
        },
      },
    },
  };
}

/** What an attempt reports; only a classified provider failure lets the chain move on. */
export interface AttemptOutcome {
  readonly outcome: string;
  readonly failure?: "provider-error" | "rate-limit";
}

export interface ChainResult<O extends AttemptOutcome> {
  /** The last attempt that ran; `undefined` when no model of the chain could even start. */
  readonly outcome: O | undefined;
  readonly served: ChildServedModel;
}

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
  readonly attempt: (role: ChildRoleBinding) => Promise<O>;
}): Promise<ChainResult<O>> {
  const chain = [input.role, ...input.fallbacks.map((step) => ({ ...input.role, ...step }))];
  const passedOver: ChildFallbackNote[] = [];
  let ran: { outcome: O; model: string } | undefined;
  // Notes recorded before the model that finally served: its own failed attempt is not one of them.
  let before = 0;
  for (const candidate of chain) {
    const model = candidate.modelReference;
    try {
      input.validate?.(candidate);
    } catch {
      passedOver.push({ model, reason: "unavailable" });
      continue;
    }
    const outcome = await input.attempt(candidate);
    ran = { outcome, model };
    before = passedOver.length;
    if (outcome.outcome !== "failed" || outcome.failure === undefined || input.signal.aborted)
      break;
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
