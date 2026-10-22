import { isDeepStrictEqual } from "node:util";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  bindCompactionHost,
  type CompactionChoice,
  type CompactionOffer,
  type ContextReadback,
} from "../context/compaction.ts";
import { UNKNOWN_MODEL_LIMITS } from "../context/capacity.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { PrivateRuntimeProvider } from "./application.ts";

export interface ContextDecisionTarget {
  readonly planId: string;
  readonly profileId: string;
  readonly runId: string;
  readonly requestId: string;
}
export function contextDecisionTarget(state: ContextReadback): ContextDecisionTarget | undefined {
  return state.offer === null
    ? undefined
    : {
        planId: state.offer.plan.id,
        profileId: state.profileId,
        runId: state.runId,
        requestId: state.requestId,
      };
}

/** Only the application user-principal route may call decide. */
export function createContextControl(input: {
  readonly journal: OpenJournal;
  readonly providers: readonly PrivateRuntimeProvider[];
  readonly publish: (method: string, value: ControlValue) => void;
}) {
  const states = new Map<string, ContextReadback>();
  const pending = new Map<
    string,
    {
      readonly target: ContextDecisionTarget;
      readonly offer: CompactionOffer;
      readonly settle: (choice: CompactionChoice) => void;
    }
  >();
  bindCompactionHost(input.journal, {
    limits: (_provider, model, admitted) => {
      const references = admitted.admission.profile.profile.sections.authReferences.values;
      const binding = input.providers.find(
        (provider) =>
          provider.credentialReference === references["credentialReference"] &&
          provider.modelReference === references["modelReference"] &&
          provider.selection.model === model,
      );
      return binding?.contextLimits ?? UNKNOWN_MODEL_LIMITS;
    },
    publish: (state) => {
      states.set(state.profileId, state);
      input.publish("runtime.context.changed", state as unknown as ControlValue);
    },
    decide: (offer, signal) => {
      const { promise, resolve } = Promise.withResolvers<CompactionChoice>();
      const state = states.get(offer.plan.scope.profileId);
      const target = state && contextDecisionTarget(state);
      if (!target || signal?.aborted) {
        resolve("decline");
        return promise;
      }
      const settle = (choice: CompactionChoice) => {
        if (!pending.delete(target.planId)) return;
        signal?.removeEventListener("abort", abort);
        input.publish("runtime.context.consent.resolved", { ...target, choice });
        resolve(choice);
      };
      const abort = () => settle("decline");
      pending.set(target.planId, { target, offer, settle });
      signal?.addEventListener("abort", abort, { once: true });
      input.publish("runtime.context.consent.pending", {
        target,
        offer,
      } as unknown as ControlValue);
      return promise;
    },
  });
  return {
    state: (profileId: string) => states.get(profileId) ?? null,
    decide(target: unknown, choice: unknown): CompactionChoice {
      if (target === null || typeof target !== "object" || Array.isArray(target))
        throw new TypeError("invalid context decision target");
      const entry = pending.get(String(Reflect.get(target, "planId")));
      if (!entry || !isDeepStrictEqual(entry.target, target))
        throw new Error("context consent is stale or does not match the admitted request");
      if (
        choice !== "once" &&
        choice !== "decline" &&
        choice !== "settings" &&
        choice !== "send-unchanged"
      )
        throw new TypeError("invalid context decision");
      if (choice === "send-unchanged" && entry.offer.capacity.trigger !== "estimated-overflow")
        throw new TypeError("send unchanged requires estimated overflow; known overflow blocks");
      entry.settle(choice);
      return choice;
    },
  };
}
