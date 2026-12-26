import type { RemoteProfilePeerWithProviderBindings } from "../../../../packages/client/src/remote-profile-peer.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { SubscriptionUsage } from "../../../../packages/protocol/src/subscription-usage.ts";
import type { ContributorReadback } from "../../../../packages/runtime/src/usage/contributors.ts";
import {
  neutralCounts,
  type UsageReadback,
} from "../../../../packages/runtime/src/usage/reported.ts";

/** One request the runtime saved, with how far it got. */
export interface SavedRequest {
  readonly submissionId: string;
  /** Admission order as a decimal string; a larger number is more recent. */
  readonly sequence: string;
  readonly state: "pending" | "outcome-unknown" | "completed" | "terminal";
}

/** One page of saved requests, newest first; `cursor` continues with older ones. */
export interface SavedRequestPage {
  readonly requests: readonly SavedRequest[];
  readonly cursor: string | undefined;
}

/** A count a provider reported, by the runtime's field name; `null` where it stated nothing. */
interface ReceiptCount {
  readonly field: string;
  readonly value: number | null;
}

export interface ReceiptCall {
  readonly effectId: string;
  readonly provider: string;
  readonly request: number;
  readonly outcome: string | null;
  readonly status: "available" | "unknown" | "unavailable";
  readonly sequence: string | null;
  readonly costUsd: number | null;
  /** `costUsd` was worked out from listed prices, not reported. */
  readonly costEstimated?: boolean;
  /** When the call finished, epoch ms; `null` for receipts saved before the runtime recorded it. */
  readonly finishedAt: number | null;
  /** When the request was sent and when its first answer text arrived, epoch ms; `null` when not timed. */
  readonly startedAt: number | null;
  readonly firstTokenAt: number | null;
  readonly counts: readonly ReceiptCount[];
  /** Set for a call made by the command reviewer; the model is `null` when it was not captured. */
  readonly reviewer:
    | { readonly model: string | null; readonly provider: string | null }
    | undefined;
}

export interface Receipt {
  readonly status: "available" | "unknown" | "unavailable";
  readonly calls: readonly ReceiptCall[];
}

export interface ContributorEntry {
  readonly kind: string;
  readonly format: string;
  readonly sourceId: string;
  readonly checksum: string;
}

interface ContributorRequest {
  readonly effectId: string;
  readonly status: "available" | "unknown" | "unavailable";
  readonly contributors: readonly ContributorEntry[];
}

export interface Contributors {
  readonly status: "available" | "unknown" | "unavailable";
  readonly requests: readonly ContributorRequest[];
}

/** The profile's subscription allowance as last observed; `undefined` when none is reported. */
export interface Allowance {
  readonly account: string | undefined;
  readonly usage: SubscriptionUsage | undefined;
}

/**
 * Saved requests of the active session and what the provider reported for each. Reads touch only
 * stored evidence: nothing is replayed and no provider is called.
 */
export interface SavedRequestsControl {
  page(cursor?: string): Promise<SavedRequestPage>;
  /** Rejects when the runtime answers for another request than the one asked. */
  receipt(submissionId: string): Promise<Receipt>;
  contributors?(submissionId: string): Promise<Contributors>;
  allowance?(): Promise<Allowance | undefined>;
}

/** Where the saved requests live: the profile and the history identity the runtime serves. */
export interface SavedScope {
  readonly profileId: string;
  readonly identity: EventHistoryIdentity;
}

const sameIdentity = (a: EventHistoryIdentity, b: EventHistoryIdentity): boolean =>
  a.runtimeId === b.runtimeId && a.historyId === b.historyId && a.sessionId === b.sessionId;

/** Sorts admission sequences, which are decimal strings, newest first. */
export const newestFirst = (a: string, b: string): number => {
  const diff = BigInt(b) - BigInt(a);
  return diff > 0n ? 1 : diff < 0n ? -1 : 0;
};

const COUNT_FIELDS = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cachedInputTokens",
  "reasoningOutputTokens",
  "cacheCreationInputTokens",
  "cacheReadInputTokens",
  "promptTokens",
  "candidateTokens",
  "cachedContentTokens",
  "thoughtTokens",
  "toolUsePromptTokens",
  "cacheWriteInputTokens",
  "completionTokens",
  "cachedPromptTokens",
  "reasoningTokens",
  "cacheWritePromptTokens",
] as const;

/** The reduction of a runtime receipt to what the view draws. */
export function receiptOf(readback: UsageReadback): Receipt {
  return {
    status: readback.status,
    calls: readback.calls.map((entry) => {
      const raw: Readonly<Record<string, unknown>> = entry.call;
      return {
        effectId: entry.effectId,
        provider: entry.call.provider,
        request: entry.call.request,
        outcome: entry.outcome,
        status: entry.usageStatus,
        sequence: entry.resultSequence,
        costUsd: entry.call.costUsd ?? entry.call.estimatedCostUsd ?? null,
        costEstimated:
          typeof entry.call.costUsd !== "number" && entry.call.estimatedCostUsd !== undefined,
        finishedAt: entry.call.finishedAtMs ?? null,
        startedAt: entry.call.startedAtMs ?? null,
        firstTokenAt: entry.call.firstTokenAtMs ?? null,
        counts: COUNT_FIELDS.filter((field) => field in raw).map((field) => ({
          field,
          value: typeof raw[field] === "number" ? raw[field] : null,
        })),
        reviewer:
          entry.purpose === "command-review"
            ? {
                model: entry.reviewer?.modelReference ?? null,
                provider: entry.reviewer?.providerReference ?? null,
              }
            : undefined,
      };
    }),
  };
}

function contributorsOf(readback: ContributorReadback): Contributors {
  return {
    status: readback.status,
    requests: readback.requests.map((request) => ({
      effectId: request.effectId,
      status: request.status,
      contributors: request.contributors.map((entry) => ({
        kind: entry.redacted.kind,
        format: entry.redacted.format,
        sourceId: entry.sourceId,
        checksum: entry.checksum,
      })),
    })),
  };
}

type Peer = Pick<
  RemoteProfilePeerWithProviderBindings,
  "getSessionUsage" | "pageSavedSessionRequests" | "getSessionContributors" | "loadDraft"
> &
  Partial<Pick<RemoteProfilePeerWithProviderBindings, "listProviderBindings">>;

/** `undefined` when the peer cannot page saved requests. `scope` is read at each call. */
export function savedRequestsControl(
  peer: Peer,
  scope: () => SavedScope | undefined,
): SavedRequestsControl | undefined {
  const pageRequests = peer.pageSavedSessionRequests?.bind(peer);
  if (pageRequests === undefined) return undefined;
  const current = (): SavedScope => {
    const value = scope();
    if (value === undefined) throw new Error("no session is open");
    return value;
  };
  const inspect = peer.getSessionContributors?.bind(peer);
  const bindings = peer.listProviderBindings?.bind(peer);
  const loadDraft = peer.loadDraft?.bind(peer);
  return {
    async page(cursor) {
      const at = current();
      const page = await pageRequests(at.identity, cursor);
      if (!sameIdentity(page.identity, at.identity) || page.profileId !== at.profileId) {
        throw new Error("saved requests answer for another session");
      }
      return {
        requests: page.requests
          .map((request) => ({
            submissionId: request.submissionId,
            sequence: request.admissionSequence,
            state: request.recovery,
          }))
          .toSorted((a, b) => newestFirst(a.sequence, b.sequence)),
        cursor: page.nextCursor ?? undefined,
      };
    },
    async receipt(submissionId) {
      const at = current();
      const readback = await peer.getSessionUsage(at.identity.sessionId, submissionId);
      if (
        readback.profileId !== at.profileId ||
        readback.submissionId !== submissionId ||
        !sameIdentity(readback.identity, at.identity)
      ) {
        throw new Error("receipt identity mismatch");
      }
      return receiptOf(readback);
    },
    ...(inspect === undefined
      ? {}
      : {
          async contributors(submissionId: string) {
            const at = current();
            const readback = await inspect(at.identity.sessionId, submissionId);
            if (
              readback.profileId !== at.profileId ||
              readback.submissionId !== submissionId ||
              !sameIdentity(readback.identity, at.identity)
            ) {
              throw new Error("contributor identity mismatch");
            }
            return contributorsOf(readback);
          },
        }),
    ...(bindings === undefined || loadDraft === undefined
      ? {}
      : {
          async allowance() {
            const draft = await loadDraft(current().profileId);
            const refs = draft.sections.authReferences.values;
            const credential = refs["credentialReference"];
            const model = refs["modelReference"];
            const binding = (await bindings()).find(
              (entry) => entry.credentialReference === credential && entry.modelReference === model,
            );
            return {
              account: typeof credential === "string" ? credential : undefined,
              usage: binding?.subscriptionUsage,
            };
          },
        }),
  };
}

/** The one way the app counts a call's tokens: the same function the runtime uses. */
export const countsOf = (call: ReceiptCall) =>
  neutralCounts(Object.fromEntries(call.counts.map((count) => [count.field, count.value])));
