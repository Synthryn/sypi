import { type ControlObject, type ControlValue } from "../../../protocol/src/session-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { Journal, JournalScope } from "../storage/journal.ts";
import {
  requestMessages,
  type MessagesResult,
  type MessagesSelection,
} from "../providers/messages.ts";
import {
  captureFileToolDescriptions,
  type FileToolDescriptions,
} from "../context/tool-descriptions.ts";
import {
  executeFileToolBatch,
  freezeFileTurnValue,
  prepareFileToolBatch,
  runSharedFileTurn,
  serializeFileToolResult,
  type FileTurnToolResult,
} from "./file-turn-core.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

export type AdmittedMessagesFileTurnResult =
  | {
      readonly status: "completed";
      readonly text: string;
      readonly messages: readonly MessagesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "provider-failed";
      readonly messages: readonly MessagesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "invalid-tool-batch";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
      readonly messages: readonly MessagesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "continuation-required";
      readonly messages: readonly MessagesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "reconciliation-required";
      readonly reason:
        | "provider-intent"
        | "provider-outcome"
        | "tool-outcome"
        | "session-suspended";
      readonly messages: readonly MessagesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    };

const LOOP_REQUEST_PREFIX = "__sypi_messages_file_loop_round_";

const TOOL_DEFINITIONS = freezeFileTurnValue([
  {
    name: "read",
    description: "Read an authorized UTF-8 text file in the admitted workspace.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string", minLength: 1 } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "edit",
    description: "Replace an authorized text file after user approval and revision checking.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1 },
        expectedRevision: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
        replacement: { type: "string" },
      },
      required: ["path", "expectedRevision", "replacement"],
      additionalProperties: false,
    },
  },
] satisfies ControlValue[]);

function toolDefinitionsWithDescriptions(
  descriptions: FileToolDescriptions,
): readonly ControlValue[] {
  if (descriptions.read === undefined && descriptions.edit === undefined) {
    return TOOL_DEFINITIONS;
  }
  return freezeFileTurnValue(
    TOOL_DEFINITIONS.map((tool) => {
      if (!isObject(tool)) return tool;
      const name = tool["name"];
      const description =
        name === "read" ? descriptions.read : name === "edit" ? descriptions.edit : undefined;
      return description === undefined ? tool : { ...tool, description };
    }),
  );
}

function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function result(
  status: AdmittedMessagesFileTurnResult["status"],
  details: Record<string, unknown>,
): AdmittedMessagesFileTurnResult {
  return Object.freeze({ status, ...details }) as AdmittedMessagesFileTurnResult;
}

function emptyMessages(): readonly MessagesResult[] {
  return Object.freeze([]);
}

function emptyToolResults(): readonly FileTurnToolResult[] {
  return Object.freeze([]);
}

function suspendedResult(): AdmittedMessagesFileTurnResult {
  return result("reconciliation-required", {
    reason: "session-suspended",
    messages: emptyMessages(),
    toolResults: emptyToolResults(),
  });
}

/** Runs admitted Messages file-tool batches until a final reply or trusted request ceiling. */
export function runAdmittedMessagesFileLoop(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: MessagesSelection;
  readonly journal: Journal;
  readonly maxModelRequests: number;
  readonly maxOutputTokens: number;
  readonly toolDescriptions?: FileToolDescriptions;
  readonly fetcher?: typeof fetch;
  readonly onProgress?: (text: string) => void;
  readonly signal?: AbortSignal;
}): Promise<AdmittedMessagesFileTurnResult> {
  const maxModelRequests = input.maxModelRequests;
  const maxOutputTokens = input.maxOutputTokens;
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) {
    throw new TypeError("maximum output tokens must be a positive safe integer");
  }

  const admitted = input.admitted;
  const journal = input.journal;
  const fetcher = input.fetcher;
  const onProgress = input.onProgress;
  const signal = input.signal;
  const selection = Object.freeze({
    accountId: input.selection.accountId,
    apiKey: input.selection.apiKey,
    model: input.selection.model,
  });
  const descriptions = captureFileToolDescriptions(input.toolDescriptions, selection.apiKey);
  const toolDefinitions = toolDefinitionsWithDescriptions(descriptions);

  return runSharedFileTurn({
    admitted,
    journal,
    provider: "messages",
    signature: [
      selection.accountId,
      selection.apiKey,
      selection.model,
      descriptions.read,
      descriptions.edit,
      maxModelRequests,
      maxOutputTokens,
    ],
    execute: (scope) =>
      executeMessagesFileLoop(
        admitted,
        selection,
        journal,
        scope,
        fetcher,
        maxModelRequests,
        maxOutputTokens,
        onProgress,
        toolDefinitions,
        signal,
      ),
    shouldSuspend: (turn) =>
      turn.status === "continuation-required" || turn.status === "reconciliation-required",
    suspendedResult,
    conflictResult: ({ sameProvider, previous }) => {
      const prior = sameProvider ? (previous as AdmittedMessagesFileTurnResult) : undefined;
      return result("reconciliation-required", {
        reason: "provider-intent",
        messages: prior?.messages ?? emptyMessages(),
        toolResults: prior?.toolResults ?? emptyToolResults(),
      });
    },
  });
}

async function executeMessagesFileLoop(
  admitted: AdmittedSubmission,
  selection: MessagesSelection,
  journal: Journal,
  scope: JournalScope,
  fetcher: typeof fetch | undefined,
  maxModelRequests: number,
  maxOutputTokens: number,
  onProgress: ((text: string) => void) | undefined,
  toolDefinitions: readonly ControlValue[],
  signal: AbortSignal | undefined,
): Promise<AdmittedMessagesFileTurnResult> {
  const admission = admitted.admission;
  const message = admission.message;
  if (
    admission.profile.profile.profileId !== admission.profileId ||
    !isObject(message) ||
    !hasExactKeys(message, ["text"]) ||
    typeof message["text"] !== "string" ||
    message["text"].length === 0
  ) {
    return result("provider-failed", {
      messages: emptyMessages(),
      toolResults: emptyToolResults(),
    });
  }

  const messages: ControlValue[] = [Object.freeze({ role: "user", content: message["text"] })];
  const toolResults: FileTurnToolResult[] = [];
  const responses: MessagesResult[] = [];
  const completedCallIds = new Set<string>();
  let currentMessages: ControlValue[] = freezeFileTurnValue(messages);

  for (let roundNumber = 1; roundNumber <= maxModelRequests; roundNumber++) {
    if (signal?.aborted) {
      return result("reconciliation-required", {
        reason: "provider-outcome",
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    const requestId = `${LOOP_REQUEST_PREFIX}${roundNumber}__`;
    const body = freezeFileTurnValue({
      max_tokens: maxOutputTokens,
      messages: currentMessages,
      tools: toolDefinitions,
    });
    const round = await requestRound({
      journal,
      scope,
      requestId,
      phase: "loop-round",
      selection,
      body,
      ...(onProgress === undefined ? {} : { onProgress }),
      ...(fetcher === undefined ? {} : { fetcher }),
      ...(signal === undefined ? {} : { signal }),
    });
    if (signal?.aborted) {
      if (round.status === "response") responses.push(round.response);
      return result("reconciliation-required", {
        reason: "provider-outcome",
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (round.status === "reconcile") {
      if (round.response) responses.push(round.response);
      return result("reconciliation-required", {
        reason: round.reason,
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const response = round.response;
    responses.push(response);
    if (response.status !== "completed") {
      return result("provider-failed", {
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (response.toolCalls.length === 0) {
      return result("completed", {
        text: response.text,
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const batch = prepareFileToolBatch(
      response.toolCalls.map(({ index, id, name, input: args }) => ({
        callId: id,
        itemId: String(index),
        name,
        arguments: args,
      })),
      completedCallIds,
    );
    if (batch.status !== "valid") {
      return result("invalid-tool-batch", {
        reason: batch.reason,
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    const assistantContent = nativeAssistantContent(response);
    if (!assistantContent) {
      return result("reconciliation-required", {
        reason: "provider-outcome",
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    for (const call of batch.calls) completedCallIds.add(call.callId);

    const execution = await executeFileToolBatch(admitted, batch.calls, signal);
    toolResults.push(...execution.toolResults);
    if (execution.status === "reconcile") {
      return result("reconciliation-required", {
        reason: "tool-outcome",
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const resultBlocks = execution.toolResults.map(({ callId, result: toolResult }) => ({
      type: "tool_result",
      tool_use_id: callId,
      content: serializeFileToolResult(toolResult),
      ...(toolResult.status === "completed" ? {} : { is_error: true }),
    })) satisfies ControlValue[];
    currentMessages = freezeFileTurnValue([
      ...currentMessages,
      Object.freeze({ role: "assistant", content: assistantContent }),
      Object.freeze({ role: "user", content: resultBlocks }),
    ]);
    if (roundNumber === maxModelRequests) {
      return result("continuation-required", {
        messages: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
  }

  return result("continuation-required", {
    messages: Object.freeze(responses),
    toolResults: Object.freeze(toolResults),
  });
}

function nativeAssistantContent(response: MessagesResult): readonly ControlValue[] | undefined {
  const content = response.message?.["content"];
  if (!Array.isArray(content)) return undefined;
  const toolBlocks = content.filter(isObject).filter((block) => block["type"] === "tool_use");
  if (toolBlocks.length !== response.toolCalls.length) return undefined;
  for (let index = 0; index < toolBlocks.length; index++) {
    const block = toolBlocks[index];
    const call = response.toolCalls[index];
    if (
      !block ||
      !call ||
      block["id"] !== call.id ||
      block["name"] !== call.name ||
      block["input"] !== call.input
    ) {
      return undefined;
    }
  }
  return content;
}

async function requestRound(input: {
  readonly journal: Journal;
  readonly scope: JournalScope;
  readonly requestId: string;
  readonly phase: "loop-round";
  readonly selection: MessagesSelection;
  readonly body: ControlObject;
  readonly fetcher?: typeof fetch;
  readonly onProgress?: (text: string) => void;
  readonly signal?: AbortSignal;
}): Promise<
  | { readonly status: "response"; readonly response: MessagesResult }
  | {
      readonly status: "reconcile";
      readonly reason: "provider-intent" | "provider-outcome";
      readonly response?: MessagesResult;
    }
> {
  try {
    const intent = await input.journal.recordIntent(input.scope, input.requestId, {
      kind: "messages-file-turn",
      phase: input.phase,
      accountId: input.selection.accountId,
      model: input.selection.model,
      body: input.body,
    });
    if (!intent.created) return { status: "reconcile", reason: "provider-intent" };
  } catch {
    return { status: "reconcile", reason: "provider-intent" };
  }

  let response: MessagesResult;
  try {
    const request = {
      selection: input.selection,
      body: input.body,
      ...(input.onProgress === undefined ? {} : { onProgress: input.onProgress }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    };
    response = input.fetcher
      ? await requestMessages(request, input.fetcher)
      : await requestMessages(request);
  } catch {
    return { status: "reconcile", reason: "provider-outcome" };
  }
  if (response.status === "unknown") {
    return { status: "reconcile", reason: "provider-outcome", response };
  }

  try {
    const receipt = await input.journal.recordResult(
      input.scope,
      input.requestId,
      response.status === "completed"
        ? "completed"
        : response.status === "cancelled"
          ? "cancelled"
          : "failed",
    );
    if (!receipt.created) return { status: "reconcile", reason: "provider-outcome", response };
  } catch {
    return { status: "reconcile", reason: "provider-outcome", response };
  }
  return { status: "response", response };
}
