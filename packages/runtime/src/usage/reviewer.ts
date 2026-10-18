import { randomUUID } from "node:crypto";
import type {
  CommandExecutionIdentity,
  ChatReviewerSelection,
} from "../commands/command-review.ts";
import {
  matchesJournalOperation,
  type Journal,
  type JournalScope,
  type JournalEffect,
} from "../storage/journal.ts";
import type { UsageReceiptStore } from "../storage/usage-receipts.ts";
import { reportedUsage, settleProviderUsage, type UsageProvider } from "./reported.ts";

export const REVIEWER_USAGE_PREFIX = "__reviewer_usage_";
export interface ReviewerAttempt {
  readonly scope: JournalScope;
  readonly effectId: string;
  readonly intentSequence: string;
  readonly operationDigest: string;
  readonly callId: string;
  readonly execution: CommandExecutionIdentity;
  readonly provider: UsageProvider;
  readonly providerReference: string;
  readonly modelReference: string;
}
export interface ReviewerAccounting {
  begin(
    selection: ChatReviewerSelection,
  ): Promise<{ completed(result: ReviewerProviderResult): Promise<void> }>;
}
type ReviewerProviderResult = {
  readonly status: string;
  readonly usage?: unknown;
  readonly usageMetadata?: unknown;
};
export function reviewerProvider(reference: string): UsageProvider | undefined {
  if (reference === "anthropic-messages") return "messages";
  if (reference === "openai-responses") return "responses";
  if (reference === "google-generate-content") return "generate-content";
  return undefined;
}
function operation(
  attempt: Pick<ReviewerAttempt, "callId" | "execution" | "providerReference" | "modelReference">,
) {
  return {
    kind: "command-review-provider",
    callId: attempt.callId,
    execution: { ...attempt.execution },
    providerReference: attempt.providerReference,
    modelReference: attempt.modelReference,
  };
}
export function matchesReviewerAttempt(
  attempt: ReviewerAttempt,
  scope: JournalScope,
  effect: JournalEffect,
): boolean {
  return (
    attempt.effectId === effect.effectId &&
    attempt.intentSequence === effect.intentSequence &&
    attempt.operationDigest === effect.operationDigest &&
    attempt.scope.clientId === scope.clientId &&
    attempt.scope.submissionId === scope.submissionId &&
    attempt.scope.identity.runtimeId === scope.identity.runtimeId &&
    attempt.scope.identity.historyId === scope.identity.historyId &&
    attempt.scope.identity.sessionId === scope.identity.sessionId &&
    reviewerProvider(attempt.providerReference) === attempt.provider &&
    matchesJournalOperation(effect, operation(attempt))
  );
}
export function createReviewerAccounting(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly callId: string;
  readonly execution: CommandExecutionIdentity;
  readonly store: UsageReceiptStore | undefined;
}): ReviewerAccounting {
  const scope = Object.freeze({
    ...input.scope,
    identity: Object.freeze({ ...input.scope.identity }),
  });
  const execution = Object.freeze({ ...input.execution });
  const callId = input.callId;
  return {
    async begin(selection: ChatReviewerSelection) {
      const provider = reviewerProvider(selection.providerReference);
      if (!provider) throw new Error("reviewer accounting unavailable");
      const effectId = `${REVIEWER_USAGE_PREFIX}${provider}_${randomUUID()}`;
      const captured = {
        callId,
        execution,
        providerReference: selection.providerReference,
        modelReference: selection.modelReference,
      };
      const intent = await input.journal.recordIntent(scope, effectId, operation(captured));
      if (!intent.created) throw new Error("reviewer attempt already admitted");
      const effect = intent.effect;
      if (!effect) throw new Error("reviewer intent unavailable");
      try {
        input.store?.recordReviewer?.({
          ...captured,
          scope,
          effectId,
          intentSequence: effect.intentSequence,
          operationDigest: effect.operationDigest,
          provider,
        });
      } catch {
        // Attribution storage is observational; the admitted request still proceeds once.
      }
      return {
        async completed(result: ReviewerProviderResult) {
          // An interrupted transport does not establish a provider outcome.
          if (result.status !== "completed") return;
          try {
            const receipt = await settleProviderUsage({
              journal: input.journal,
              scope,
              effectId,
              outcome: "completed",
              call: () => reportedUsage(provider, 1, result),
              recordUsage: (observation) => input.store?.record(observation),
            });
            if (!receipt.created)
              input.store?.record({
                scope,
                effectId,
                resultSequence: receipt.sequence,
                call: reportedUsage(provider, 1, result),
              });
          } catch {
            // Terminal admission guards remain authoritative; readback stays unknown.
          }
        },
      };
    },
  };
}
