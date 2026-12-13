import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  OPENAI_COMPACT_ENDPOINT,
  type ResponsesSelection,
} from "../providers/_dialects/responses.ts";
import {
  MAX_OPAQUE_BYTES,
  replayableOpaque,
  type CompactionCheckpoint,
  type CompactionPlan,
} from "../storage/compaction.ts";
import { ContextBlockedError } from "../context/compaction.ts";
import type { ConversationRequestCut } from "../storage/conversation.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import { reportedUsage, settleProviderUsage, type RecordUsage } from "../usage/reported.ts";
import { timeRequest } from "../usage/request-timing.ts";

/** How long the compact request may run before the local summary takes over. */
export const NATIVE_COMPACT_DEADLINE_MS = 120_000;

/** Only the API-key OpenAI route has the V1 endpoint; xai, azure, meta and the subscription backend do not. */
export const supportsNativeCompaction = (selection: ResponsesSelection): boolean =>
  selection.service === undefined || selection.service === "openai";

/**
 * The V1 request: the summary request's history, preceded by the provider items an earlier
 * compaction left for this same account and model. No tools, stream or store.
 */
export function nativeCompactBody(
  summaryBody: ControlObject,
  model: string,
  prior: readonly ControlObject[],
): ControlObject {
  const input = summaryBody["input"];
  return {
    model,
    input: [...prior, ...(Array.isArray(input) ? input : [])],
    instructions:
      typeof summaryBody["instructions"] === "string" ? summaryBody["instructions"] : "",
  };
}

/** The prior checkpoint's provider items, when they are this account's and this model's. */
export const priorNativeItems = (
  checkpoint: CompactionCheckpoint | undefined,
  binding: { providerId: string; accountBindingId: string; model: string },
): readonly ControlObject[] => replayableOpaque(checkpoint, binding) ?? [];

/**
 * Compaction stopped for lack of room while carrying an earlier checkpoint's provider items: plan once
 * more from the nearest checkpoint without them, so the span they covered is summarised again.
 */
export const carriedItemsLeftNoRoom = (
  error: unknown,
  cut: ConversationRequestCut,
  alreadyRetried: boolean,
): boolean =>
  !alreadyRetried &&
  error instanceof ContextBlockedError &&
  error.message === "insufficient-reduction" &&
  cut.checkpoint?.opaque !== undefined;

export interface ReplanConsent {
  readonly consented: (plan: CompactionPlan) => boolean;
}

/**
 * The re-plan reuses the person's answer only for what they were shown: they chose "once" for the
 * first plan, and the re-plan goes to the same account and model and sends no source they were not asked about.
 */
export const replanConsent = (error: ContextBlockedError): ReplanConsent => ({
  consented: (plan) => {
    const asked = error.consentedPlan;
    if (asked === undefined) return false;
    const sources = new Set(asked.sourceSequences);
    return (
      plan.providerId === asked.providerId &&
      plan.accountBindingId === asked.accountBindingId &&
      plan.model === asked.model &&
      plan.sourceSequences.every((sequence) => sources.has(sequence))
    );
  },
});

/** The last `compaction` (with encrypted content) or `compaction_summary` item of a compact reply; anything else is a failure. */
export function nativeCompactionItem(reply: unknown): ControlObject | undefined {
  const output = (reply as { readonly output?: unknown } | null)?.output;
  if (!Array.isArray(output)) return undefined;
  for (let index = output.length - 1; index >= 0; index--) {
    const item: unknown = output[index];
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const { type, encrypted_content: encrypted } = item as Record<string, ControlValue>;
    if (
      (type === "compaction" && typeof encrypted === "string" && encrypted !== "") ||
      type === "compaction_summary"
    )
      return item as ControlObject;
  }
  return undefined;
}

/** What the checkpoint says in text: the provider holds the history, and a different account or model cannot read it. */
export const NATIVE_STUB_TEXT =
  "[Older conversation was compacted by the provider. That state is readable only with the account and model that made it, so for any other the user prompts below are what remains.]";

/**
 * One compact request for the older history. Returns the checkpoint text, the effect that holds it
 * and the provider's items for the checkpoint, or `undefined` when the caller must fall
 * back to the ordinary summary (refused, timed out, malformed, no usable item, or too large).
 */
export async function nativeResponsesSummary(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly effectId: string;
  readonly selection: ResponsesSelection;
  readonly body: ControlObject;
  readonly intent: ControlObject;
  readonly fits: (body: ControlObject) => boolean;
  readonly recordUsage?: RecordUsage;
  readonly fetcher?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<
  { text: string; completed: true; effectId: string; opaque: readonly ControlObject[] } | undefined
> {
  if (!input.fits(input.body)) return undefined;
  const receipt = await input.journal.recordIntent(input.scope, input.effectId, input.intent);
  if (!receipt.created) return undefined;
  const timer = timeRequest(undefined, false);
  let reply: unknown;
  let ok = false;
  try {
    const signals = [AbortSignal.timeout(NATIVE_COMPACT_DEADLINE_MS)];
    if (input.signal !== undefined) signals.push(input.signal);
    const response = await (input.fetcher ?? fetch)(OPENAI_COMPACT_ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.selection.apiKey}`,
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(input.body),
      redirect: "manual",
      signal: AbortSignal.any(signals),
    });
    ok = response.ok;
    reply = ok ? await response.json() : await response.body?.cancel();
  } catch {
    ok = false;
  }
  const item = ok ? nativeCompactionItem(reply) : undefined;
  const bounded = item !== undefined && JSON.stringify(item).length <= MAX_OPAQUE_BYTES;
  try {
    await settleProviderUsage({
      journal: input.journal,
      scope: input.scope,
      effectId: input.effectId,
      outcome: bounded ? "completed" : input.signal?.aborted ? "cancelled" : "failed",
      call: () => reportedUsage("responses", 1, reply),
      timing: timer.timing(),
      ...(input.recordUsage === undefined ? {} : { recordUsage: input.recordUsage }),
    });
  } catch (error) {
    // An effect with an unknown outcome must be reconciled, so no fallback may commit after it.
    throw new ContextBlockedError(
      `native compaction effect ${input.effectId} could not be settled: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  input.signal?.throwIfAborted();
  if (!bounded) return undefined;
  return { text: NATIVE_STUB_TEXT, completed: true, effectId: input.effectId, opaque: [item] };
}
