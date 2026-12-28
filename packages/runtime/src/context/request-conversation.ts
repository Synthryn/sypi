import type { OpenJournal } from "../storage/journal.ts";
import {
  type AdmittedSubmission,
  scopeOf,
  USER_RECORD_ID,
  checkCredential,
  ProviderRequestContextError,
} from "./request-records.ts";
import { settlePrepared } from "./async-compaction.ts";
import { onceSpaceReturns } from "../storage/full-disk.ts";
import { type NativeProviderFamily, providerIdFor } from "./request-provider-ids.ts";
import type {
  ChatCompletionsService,
  CapturedChatCompletionsOptions,
} from "../providers/_dialects/chat-completions-request.ts";
import type { ResponsesSelection, MetaResponsesOptions } from "../providers/_dialects/responses.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import {
  type ConversationRecordInput,
  prepareConversationWrite,
  UnboundedValueError,
} from "../storage/conversation.ts";
import type { FileTurnToolResult } from "../agent/file-turn-core.ts";
import { projectToolResult } from "../plugins/result-projection.ts";

export async function appendAdmittedUserMessage(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
): Promise<void> {
  await journal.conversation.appendRecord({
    ...scopeOf(admitted),
    recordId: USER_RECORD_ID,
    kind: "user-message",
    content: admitted.admission.message,
  });
}

/** The next message of a turn a plugin kept going: the model reads it like any user message. */
export async function appendContinuationMessage(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
  ordinal: number,
  text: string,
): Promise<void> {
  await journal.conversation.appendRecord({
    ...scopeOf(admitted),
    recordId: `continuation-${ordinal}`,
    kind: "user-message",
    content: { text },
  });
}

/**
 * A short instruction from the runtime to the model, read like a user message at its next request.
 * It rides the continuation record kind so it never counts as a second prompt of the submission.
 */
export async function appendNoteMessage(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
  id: string,
  text: string,
): Promise<void> {
  await journal.conversation.appendRecord({
    ...scopeOf(admitted),
    recordId: `continuation-note-${id}`,
    kind: "user-message",
    content: { text },
  });
}

interface AssistantMessageInput {
  readonly admitted: AdmittedSubmission;
  readonly requestId: string;
  readonly provider: NativeProviderFamily;
  readonly service?: ChatCompletionsService;
  readonly responsesService?: ResponsesSelection["service"];
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
  readonly model?: string;
  readonly bedrockRegion?: string;
  readonly bedrockMaxOutputTokens?: number;
  readonly chatCompletionsOptions?: CapturedChatCompletionsOptions;
  readonly accountBindingId: string;
  readonly apiKey: string;
  readonly text: string;
  readonly opaque: ControlValue;
}

function assistantMessageRecord(input: AssistantMessageInput): ConversationRecordInput {
  return {
    ...scopeOf(input.admitted),
    recordId: `assistant:${input.requestId}`,
    kind: "assistant-message",
    content: { text: input.text },
    provider: {
      providerId: providerIdFor(
        input.provider,
        input.service,
        input.model,
        input.chatCompletionsOptions,
        input.responsesService,
        input.metaOptions,
        input.azureResourceHost,
        input.bedrockRegion,
        input.bedrockMaxOutputTokens,
      ),
      accountBindingId: input.accountBindingId,
      opaque: input.opaque,
    },
  };
}

function checkedAssistantOpaque(input: AssistantMessageInput): ControlValue {
  const original = input.opaque;
  let nonFinite = false;
  const capture = () =>
    JSON.stringify(original, (_key, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) nonFinite = true;
      return item;
    });
  let serialized: string | undefined;
  if (input.apiKey === "") {
    try {
      serialized = capture();
    } catch {
      throw new TypeError("opaque provider history must be JSON-compatible");
    }
  } else {
    serialized = capture();
  }
  if (serialized === undefined) {
    if (original === undefined) return original;
    throw new TypeError("opaque provider history must be JSON-compatible");
  }
  const opaque = JSON.parse(serialized) as ControlValue;
  checkCredential(opaque, input.apiKey);
  // Preserve credential-first refusal without losing non-finite values to JSON normalization.
  if (nonFinite) throw new TypeError("opaque provider history must be JSON-compatible");
  return opaque;
}

/** Validates the exact assistant projection before a provider request is receipted as complete. */
export function preflightAssistantMessage(
  input: AssistantMessageInput,
): "ready" | "capacity-exceeded" | "credential-reflected" {
  const snapshot = { ...input };
  let opaque: ControlValue;
  try {
    opaque = checkedAssistantOpaque(snapshot);
  } catch (error) {
    if (error instanceof ProviderRequestContextError) return "credential-reflected";
    throw error;
  }
  try {
    prepareConversationWrite(assistantMessageRecord({ ...snapshot, opaque }));
  } catch (error) {
    if (error instanceof RangeError || error instanceof UnboundedValueError) {
      return "capacity-exceeded";
    }
    throw error;
  }
  return "ready";
}

export async function appendAssistantMessage(
  input: AssistantMessageInput & { readonly journal: OpenJournal },
): Promise<void> {
  const snapshot = { ...input };
  const opaque = checkedAssistantOpaque(snapshot);
  await snapshot.journal.conversation.appendRecord(assistantMessageRecord({ ...snapshot, opaque }));
}

export async function appendToolResults(input: {
  readonly signal?: AbortSignal;
  readonly journal: OpenJournal;
  readonly admitted: AdmittedSubmission;
  readonly results: readonly FileTurnToolResult[];
  readonly provider: NativeProviderFamily;
  readonly service?: ChatCompletionsService;
  readonly responsesService?: ResponsesSelection["service"];
  readonly azureResourceHost?: string;
  readonly metaOptions?: MetaResponsesOptions;
  readonly model?: string;
  readonly bedrockRegion?: string;
  readonly bedrockMaxOutputTokens?: number;
  readonly chatCompletionsOptions?: CapturedChatCompletionsOptions;
  readonly accountBindingId: string;
  readonly callOpaque?: ReadonlyMap<string, ControlValue>;
}): Promise<void> {
  for (const { callId, result } of input.results) {
    if (result.status === "reconcile") continue;
    const opaque = input.callOpaque?.get(callId);
    await input.journal.conversation.appendRecord({
      ...scopeOf(input.admitted),
      recordId: `tool-result:${callId}`,
      kind: "tool-result",
      effectId: callId,
      content: await projectToolResult(input.admitted, callId, result, input.signal),
      provider: {
        providerId: providerIdFor(
          input.provider,
          input.service,
          input.model,
          input.chatCompletionsOptions,
          input.responsesService,
          input.metaOptions,
          input.azureResourceHost,
          input.bedrockRegion,
          input.bedrockMaxOutputTokens,
        ),
        accountBindingId: input.accountBindingId,
        ...(opaque === undefined ? {} : { opaque }),
      },
    });
  }
}

export async function completeConversationSubmission(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
): Promise<void> {
  await settlePrepared(journal, scopeOf(admitted).identity.sessionId);
  await journal.conversation.completeSubmission(scopeOf(admitted));
}

/**
 * Closes a user-stopped turn so the next message continues its context. The interrupted model
 * request keeps its unknown outcome; any other effect without an outcome keeps the submission open.
 */
export async function closeStoppedConversation(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
  interruptedRequestId?: string,
): Promise<boolean> {
  try {
    await settlePrepared(journal, scopeOf(admitted).identity.sessionId);
    return await onceSpaceReturns(journal, scopeOf(admitted).identity.sessionId, () =>
      journal.conversation.completeSubmission(scopeOf(admitted), interruptedRequestId),
    );
  } catch {
    return false;
  }
}

/**
 * Closes a turn that is over although a tool's outcome was never recorded. The effect keeps its unknown
 * outcome, is never repeated, and the next request tells the model so. False when the store refused.
 */
export async function closeUnknownOutcome(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
): Promise<boolean> {
  try {
    await settlePrepared(journal, scopeOf(admitted).identity.sessionId);
    await onceSpaceReturns(journal, scopeOf(admitted).identity.sessionId, () =>
      journal.conversation.completeSubmission(scopeOf(admitted), undefined, true),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * A model request has no workspace effect, so a transport or protocol failure leaves only its own
 * outcome unknown: close the submission so the next message continues. A response that echoed the
 * credential stays fenced.
 */
export async function closeFailedProviderRequest(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
  requestId: string,
  response: object | undefined,
): Promise<boolean> {
  const error = response && "error" in response ? response.error : undefined;
  if (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    error.reason === "credential-reflected-in-response"
  )
    return false;
  return closeStoppedConversation(journal, admitted, requestId);
}

export async function completeRefusedConversationIfSafe(
  journal: OpenJournal,
  admitted: AdmittedSubmission,
): Promise<boolean> {
  try {
    await settlePrepared(journal, scopeOf(admitted).identity.sessionId);
    await onceSpaceReturns(journal, scopeOf(admitted).identity.sessionId, () =>
      journal.conversation.completeSubmission(scopeOf(admitted)),
    );
    return true;
  } catch {
    return false;
  }
}
