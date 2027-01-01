import type { RuntimeEvent } from "./application/private-rules.ts";
import { neutralUsage, type UsageObservation } from "../usage/reported.ts";
import { createOriginalStore } from "../artifacts/originals.ts";
import { ORIGINAL_DAY_MS } from "../artifacts/retention.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  bindCompactionHost,
  type CompactionChoice,
  type CompactionOffer,
  type ContextReadback,
  type CompactionOriginal,
  type ManualCompaction,
} from "../context/compaction.ts";
import { UNKNOWN_MODEL_LIMITS } from "../context/capacity.ts";
import {
  bindPruneHost,
  plan,
  type Observed,
  type PruneReport,
  type PruneRequest,
} from "../context/prune.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { ConversationRecord } from "../storage/conversation.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { PrivateRuntimeProvider } from "./application/types.ts";

export interface ContextDecisionTarget {
  readonly planId: string;
  readonly profileId: string;
  readonly runId: string;
  readonly requestId: string;
}
function contextDecisionTarget(state: ContextReadback): ContextDecisionTarget | undefined {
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
  readonly publish: (method: RuntimeEvent, value: ControlValue) => void;
  readonly originalsDirectory: string;
  readonly retentionDays: () => number;
  /** The context window the person chose for a model, when it applies. */
  readonly chosenWindow?: (provider: PrivateRuntimeProvider) => number | undefined;
  /** The window the account's model list states, for a binding that carries none. */
  readonly listedWindow?: (provider: PrivateRuntimeProvider) => number | undefined;
  readonly learnWindow?: (provider: PrivateRuntimeProvider) => Promise<void>;
  /** Whether a provider listing said the model reads images. */
  readonly readsImages?: (
    model: string,
    admitted: NonNullable<ClientSubmitResult["admitted"]>,
  ) => boolean;
}) {
  const states = new Map<string, ContextReadback>();
  const manual = new Map<string, ManualCompaction>();
  const pending = new Map<
    string,
    {
      readonly target: ContextDecisionTarget;
      readonly offer: CompactionOffer;
      readonly settle: (choice: CompactionChoice) => void;
    }
  >();
  /** Tool results the user dropped from each session's requests, and what each session's last request held. */
  const dropped = new Map<string, Set<string>>();
  const observed = new Map<string, readonly Observed[]>();
  const originalsOf = async (records: readonly ConversationRecord[]) => {
    const originals: CompactionOriginal[] = [];
    const seen = new Set<string>();
    const days = input.retentionDays();
    for (const record of records) {
      if (record.effectId === undefined) continue;
      const scope = {
        identity: record.identity,
        clientId: record.clientId,
        submissionId: record.submissionId,
        profileId: record.profileId,
      };
      const key = JSON.stringify([scope, record.effectId]);
      if (seen.has(key)) continue;
      seen.add(key);
      const submission = await input.journal.readSubmission({
        identity: scope.identity,
        clientId: scope.clientId,
        submissionId: scope.submissionId,
      });
      const effect = submission?.effects.find(
        (candidate) => candidate.effectId === record.effectId,
      );
      const lifetime =
        effect && submission
          ? await createOriginalStore({
              directory: input.originalsDirectory,
              scope: submission.scope,
              journal: input.journal,
            }).lifetime(effect)
          : undefined;
      originals.push({
        scope,
        effectId: record.effectId,
        pinned: lifetime?.pinned ?? null,
        expired: lifetime?.expired ?? null,
        expiresAt: lifetime === undefined ? null : lifetime.createdAt + days * ORIGINAL_DAY_MS,
      });
    }
    return originals;
  };
  const restorable = async (records: readonly ConversationRecord[]) =>
    new Set(
      (await originalsOf(records))
        .filter((original) => original.expired === false)
        .map((o) => o.effectId),
    );
  bindPruneHost(input.journal, {
    dropped: (sessionId) => dropped.get(sessionId) ?? new Set(),
    observe: (sessionId, results) => void observed.set(sessionId, results),
    restorable,
    drop: (sessionId, effectIds, restore = false) => {
      const held = dropped.get(sessionId) ?? new Set<string>();
      for (const effectId of effectIds) {
        if (restore) held.delete(effectId);
        else held.add(effectId);
      }
      dropped.set(sessionId, held);
    },
  });
  const bindingFor = (model: string, admitted: NonNullable<ClientSubmitResult["admitted"]>) => {
    const references = admitted.admission.profile.profile.sections.authReferences.values;
    return input.providers.find(
      (provider) =>
        provider.credentialReference === references["credentialReference"] &&
        provider.modelReference === references["modelReference"] &&
        provider.selection.model === model,
    );
  };
  bindCompactionHost(input.journal, {
    prepare: async (model, admitted) => {
      const binding = bindingFor(model, admitted);
      if (binding && (binding.contextLimits?.contextWindow ?? null) === null)
        await input.learnWindow?.(binding);
    },
    limits: (_provider, model, admitted) => {
      const binding = bindingFor(model, admitted);
      const limits = binding?.contextLimits ?? UNKNOWN_MODEL_LIMITS;
      const chosen = binding && input.chosenWindow?.(binding);
      if (chosen !== undefined)
        return { ...limits, contextWindow: chosen, source: "context window you chose" };
      const listed =
        limits.contextWindow === null && binding ? input.listedWindow?.(binding) : undefined;
      return listed === undefined
        ? limits
        : { ...limits, contextWindow: listed, source: "the provider's model list" };
    },
    ...(input.readsImages && { readsImages: input.readsImages }),
    originals: originalsOf,
    takeManual: (sessionId) => {
      const staged = manual.get(sessionId);
      manual.delete(sessionId);
      return staged;
    },
    publish: (state) => {
      states.set(state.sessionId, state);
      input.publish("runtime.context.changed", state as unknown as ControlValue);
    },
    decide: (offer, signal) =>
      new Promise<CompactionChoice>((resolve) => {
        const state = states.get(offer.plan.scope.identity.sessionId);
        const target = state && contextDecisionTarget(state);
        if (!target || signal?.aborted) {
          resolve("decline");
          return;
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
      }),
  });
  return {
    state: (sessionId: string) => states.get(sessionId) ?? null,
    /** The provider counted the request the readback describes: its size is known, not estimated. */
    reported(sessionId: string, call: UsageObservation["call"]): void {
      const state = states.get(sessionId);
      const tokens = neutralUsage(call).inputTokens;
      if (state === undefined || tokens === null || !Number.isSafeInteger(tokens) || tokens < 0)
        return;
      const { capacity } = state;
      const allowance = capacity.inputAllowance;
      const next: ContextReadback = {
        ...state,
        capacity: {
          ...capacity,
          input: { status: "known", tokens, source: "provider-reported input tokens" },
          ratio: allowance !== null && allowance > 0 ? tokens / allowance : null,
        },
      };
      states.set(sessionId, next);
      input.publish("runtime.context.changed", next as unknown as ControlValue);
    },
    /** Compacts the session's conversation at its next request; a later call replaces the staged one. */
    stageManual(sessionId: string, instructions: string, method?: "shake"): void {
      manual.set(sessionId, method === undefined ? { instructions } : { instructions, method });
    },
    unstageManual: (sessionId: string): boolean => manual.delete(sessionId),
    /**
     * Drops tool results from the model's requests (never from the stored conversation or originals),
     * chosen from what the session's last request carried. `dryRun` only reports; `restore` sends the
     * named dropped results again, or every one when none are named. Held in memory: a runtime restart
     * sends them again unless the profile's auto-prune setting drops them.
     */
    async prune(
      sessionId: string,
      request: PruneRequest | { readonly mode: "restore"; readonly effectIds?: readonly string[] },
      dryRun: boolean,
    ): Promise<PruneReport | { readonly mode: "restore"; readonly restored: readonly string[] }> {
      const held = dropped.get(sessionId);
      if (request.mode === "restore") {
        const named = request.effectIds ?? [...(held ?? [])];
        const restored = named.filter((effectId) =>
          dryRun ? held?.has(effectId) === true : held?.delete(effectId) === true,
        );
        if (dryRun) return { mode: "restore", restored };
        if (restored.length > 0) input.publish("runtime.context.pruned", { sessionId, restored });
        return { mode: "restore", restored };
      }
      // Canonical records never hold a stand-in, so a result is dropped exactly when it is held.
      const results = (observed.get(sessionId) ?? []).map((result) => ({
        ...result,
        dropped: held?.has(result.effectId) === true,
      }));
      const candidates = results.filter((result) => !result.dropped);
      const readable = await restorable(candidates.map((result) => result.record));
      const report = plan(results, request, readable, observed.has(sessionId));
      if (dryRun) return { ...report, dryRun: true };
      if (report.dropped.length > 0) {
        const into = held ?? new Set<string>();
        for (const { effectId } of report.dropped) into.add(effectId);
        dropped.set(sessionId, into);
        input.publish("runtime.context.pruned", { sessionId, ...report });
      }
      return report;
    },
    decide(target: unknown, choice: unknown): CompactionChoice {
      if (target === null || typeof target !== "object" || Array.isArray(target))
        throw new TypeError("invalid context decision target");
      const entry = pending.get(String(Reflect.get(target, "planId")));
      if (
        !entry ||
        Object.keys(target).length !== 4 ||
        !Object.entries(entry.target).every(([key, value]) => Reflect.get(target, key) === value)
      )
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
