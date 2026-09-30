import {
  parseControlFrame,
  type ControlObject,
  type ControlValue,
} from "../../../protocol/src/session-contract.ts";
import {
  requestResponses,
  type ResponsesResult,
  type ResponsesSelection,
  type ResponsesToolCall,
} from "../providers/responses.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { Journal } from "../storage/journal.ts";
import {
  validateManagedFileRelativePath,
  validateManagedFileReplacement,
  type ManagedFileToolResult,
} from "../tools/managed-files.ts";

type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

type FileToolCall =
  | { readonly kind: "read"; readonly callId: string; readonly path: string }
  | {
      readonly kind: "edit";
      readonly callId: string;
      readonly path: string;
      readonly expectedRevision: string;
      readonly replacement: string;
    };

export interface FileTurnToolResult {
  readonly callId: string;
  readonly result: ManagedFileToolResult;
}

export type AdmittedResponsesFileTurnResult =
  | {
      readonly status: "completed";
      readonly text: string;
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "provider-failed";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "invalid-tool-batch";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "continuation-required";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    }
  | {
      readonly status: "reconciliation-required";
      readonly reason: "provider-intent" | "provider-outcome" | "tool-outcome";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    };

const INITIAL_REQUEST_ID = "__sypi_file_turn_provider_initial__";
const CONTINUATION_REQUEST_ID = "__sypi_file_turn_provider_continuation__";
const REVISION = /^sha256:[0-9a-f]{64}$/u;

function freezeTree<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeTree(child);
  return Object.freeze(value);
}

const TOOL_DEFINITIONS = freezeTree([
  {
    type: "function",
    name: "read",
    description: "Read an authorized UTF-8 text file in the admitted workspace.",
    parameters: {
      type: "object",
      properties: { path: { type: "string", minLength: 1 } },
      required: ["path"],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    type: "function",
    name: "edit",
    description: "Replace an authorized text file after user approval and revision checking.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", minLength: 1 },
        expectedRevision: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" },
        replacement: { type: "string" },
      },
      required: ["path", "expectedRevision", "replacement"],
      additionalProperties: false,
    },
    strict: true,
  },
] satisfies ControlValue[]);

const activeTurns = new WeakMap<
  AdmittedSubmission["admission"],
  {
    readonly journal: Journal;
    readonly selection: ResponsesSelection;
    readonly promise: Promise<AdmittedResponsesFileTurnResult>;
  }
>();

function isObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function toolCallBatch(calls: readonly ResponsesToolCall[]):
  | { readonly status: "valid"; readonly calls: readonly FileToolCall[] }
  | {
      readonly status: "invalid";
      readonly reason: "malformed-call" | "duplicate-call" | "unsupported-tool";
    } {
  const ids = new Set<string>();
  const items = new Set<string>();
  const parsed: FileToolCall[] = [];
  for (const call of calls) {
    if (
      call.callId.length === 0 ||
      call.callId.length > 256 ||
      call.callId.includes("\0") ||
      call.itemId.length === 0 ||
      call.itemId.length > 256 ||
      call.itemId.includes("\0")
    ) {
      return { status: "invalid", reason: "malformed-call" };
    }
    if (
      ids.has(call.callId) ||
      items.has(call.itemId) ||
      call.callId === INITIAL_REQUEST_ID ||
      call.callId === CONTINUATION_REQUEST_ID
    ) {
      return { status: "invalid", reason: "duplicate-call" };
    }
    ids.add(call.callId);
    items.add(call.itemId);

    let value: ControlValue;
    try {
      value = parseControlFrame(new TextEncoder().encode(`${call.arguments}\n`)).value;
    } catch {
      return { status: "invalid", reason: "malformed-call" };
    }
    if (!isObject(value)) return { status: "invalid", reason: "malformed-call" };
    const path = value["path"];
    if (typeof path !== "string") return { status: "invalid", reason: "malformed-call" };
    if (call.name === "read" && hasExactKeys(value, ["path"])) {
      try {
        validateManagedFileRelativePath(path, "file path");
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(Object.freeze({ kind: "read", callId: call.callId, path }));
      continue;
    }
    if (call.name === "edit" && hasExactKeys(value, ["path", "expectedRevision", "replacement"])) {
      const expectedRevision = value["expectedRevision"];
      const replacement = value["replacement"];
      if (
        typeof expectedRevision !== "string" ||
        !REVISION.test(expectedRevision) ||
        typeof replacement !== "string"
      ) {
        return { status: "invalid", reason: "malformed-call" };
      }
      try {
        validateManagedFileRelativePath(path, "file path");
        validateManagedFileReplacement(replacement);
      } catch {
        return { status: "invalid", reason: "malformed-call" };
      }
      parsed.push(
        Object.freeze({
          kind: "edit",
          callId: call.callId,
          path,
          expectedRevision,
          replacement,
        }),
      );
      continue;
    }
    if (call.name !== "read" && call.name !== "edit") {
      return { status: "invalid", reason: "unsupported-tool" };
    }
    return { status: "invalid", reason: "malformed-call" };
  }
  return { status: "valid", calls: Object.freeze(parsed) };
}

function responseOutput(response: ResponsesResult): readonly ControlValue[] | undefined {
  const event = response.events.findLast((candidate) => candidate.type === "response.completed");
  const value = event?.payload["response"];
  if (value === undefined || !isObject(value)) return undefined;
  const output = value["output"];
  return Array.isArray(output) ? output : undefined;
}

function toolOutput(toolResult: ManagedFileToolResult): string {
  const output = JSON.stringify(toolResult);
  if (output === undefined) throw new TypeError("file tool result is not JSON-compatible");
  return output;
}

function result(
  status: AdmittedResponsesFileTurnResult["status"],
  details: Record<string, unknown>,
): AdmittedResponsesFileTurnResult {
  return Object.freeze({ status, ...details }) as AdmittedResponsesFileTurnResult;
}

function sameSelection(left: ResponsesSelection, right: ResponsesSelection): boolean {
  return (
    left.accountId === right.accountId && left.apiKey === right.apiKey && left.model === right.model
  );
}

/** Runs one admitted message, one complete file-tool batch and one provider continuation. */
export function runAdmittedResponsesFileTurn(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ResponsesSelection;
  readonly journal: Journal;
  readonly fetcher?: typeof fetch;
}): Promise<AdmittedResponsesFileTurnResult> {
  const admission = input.admitted.admission;
  const selection = Object.freeze({
    accountId: input.selection.accountId,
    apiKey: input.selection.apiKey,
    model: input.selection.model,
  });
  const existing = activeTurns.get(admission);
  if (existing) {
    if (existing.journal === input.journal && sameSelection(existing.selection, selection)) {
      return existing.promise;
    }
    return Promise.resolve(
      result("reconciliation-required", {
        reason: "provider-intent",
        responses: Object.freeze([]),
        toolResults: Object.freeze([]),
      }),
    );
  }

  const promise = Promise.resolve().then(() =>
    executeTurn(input.admitted, selection, input.journal, input.fetcher),
  );
  activeTurns.set(admission, { journal: input.journal, selection, promise });
  return promise;
}

async function executeTurn(
  admitted: AdmittedSubmission,
  selection: ResponsesSelection,
  journal: Journal,
  fetcher: typeof fetch | undefined,
): Promise<AdmittedResponsesFileTurnResult> {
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
      responses: Object.freeze([]),
      toolResults: Object.freeze([]),
    });
  }

  const canonicalInput = freezeTree([
    { role: "user", content: message["text"] },
  ] satisfies ControlValue[]);
  const requestBody: ControlObject = freezeTree({
    input: canonicalInput,
    tools: TOOL_DEFINITIONS,
  });
  const initial = await requestRound({
    journal,
    scope: admission.scope,
    requestId: INITIAL_REQUEST_ID,
    phase: "initial",
    selection,
    body: requestBody,
    ...(fetcher === undefined ? {} : { fetcher }),
  });
  if (initial.status === "reconcile") {
    return result("reconciliation-required", {
      reason: initial.reason,
      responses: initial.response ? Object.freeze([initial.response]) : Object.freeze([]),
      toolResults: Object.freeze([]),
    });
  }
  const first = initial.response;
  if (first.status !== "completed") {
    return result("provider-failed", {
      responses: Object.freeze([first]),
      toolResults: Object.freeze([]),
    });
  }
  if (first.toolCalls.length === 0) {
    return result("completed", {
      text: first.text,
      responses: Object.freeze([first]),
      toolResults: Object.freeze([]),
    });
  }

  const batch = toolCallBatch(first.toolCalls);
  if (batch.status !== "valid") {
    return result("invalid-tool-batch", {
      reason: batch.reason,
      responses: Object.freeze([first]),
      toolResults: Object.freeze([]),
    });
  }
  const providerOutput = responseOutput(first);
  if (!providerOutput) {
    return result("reconciliation-required", {
      reason: "provider-outcome",
      responses: Object.freeze([first]),
      toolResults: Object.freeze([]),
    });
  }

  const toolResults: FileTurnToolResult[] = [];
  const outputs: ControlValue[] = [];
  for (const call of batch.calls) {
    let toolResult: ManagedFileToolResult;
    try {
      toolResult =
        call.kind === "read"
          ? await admitted.tools.read({ callId: call.callId, path: call.path })
          : await admitted.tools.edit({
              callId: call.callId,
              path: call.path,
              expectedRevision: call.expectedRevision,
              replacement: call.replacement,
            });
    } catch {
      return result("reconciliation-required", {
        reason: "tool-outcome",
        responses: Object.freeze([first]),
        toolResults: Object.freeze(toolResults),
      });
    }
    const completed = Object.freeze({ callId: call.callId, result: toolResult });
    toolResults.push(completed);
    if (toolResult.status === "reconcile") {
      return result("reconciliation-required", {
        reason: "tool-outcome",
        responses: Object.freeze([first]),
        toolResults: Object.freeze(toolResults),
      });
    }
    outputs.push(
      Object.freeze({
        type: "function_call_output",
        call_id: call.callId,
        output: toolOutput(toolResult),
      }),
    );
  }

  const continuationInput = freezeTree([...canonicalInput, ...providerOutput, ...outputs]);
  const continuationBody: ControlObject = freezeTree({
    input: continuationInput,
    tools: TOOL_DEFINITIONS,
  });
  const continuation = await requestRound({
    journal,
    scope: admission.scope,
    requestId: CONTINUATION_REQUEST_ID,
    phase: "continuation",
    selection,
    body: continuationBody,
    ...(fetcher === undefined ? {} : { fetcher }),
  });
  if (continuation.status === "reconcile") {
    return result("reconciliation-required", {
      reason: continuation.reason,
      responses: continuation.response
        ? Object.freeze([first, continuation.response])
        : Object.freeze([first]),
      toolResults: Object.freeze(toolResults),
    });
  }
  const second = continuation.response;
  if (second.status !== "completed") {
    return result("provider-failed", {
      responses: Object.freeze([first, second]),
      toolResults: Object.freeze(toolResults),
    });
  }
  if (second.toolCalls.length > 0) {
    return result("continuation-required", {
      responses: Object.freeze([first, second]),
      toolResults: Object.freeze(toolResults),
    });
  }
  return result("completed", {
    text: second.text,
    responses: Object.freeze([first, second]),
    toolResults: Object.freeze(toolResults),
  });
}

async function requestRound(input: {
  readonly journal: Journal;
  readonly scope: AdmittedSubmission["admission"]["scope"];
  readonly requestId: string;
  readonly phase: "initial" | "continuation";
  readonly selection: ResponsesSelection;
  readonly body: ControlObject;
  readonly fetcher?: typeof fetch;
}): Promise<
  | { readonly status: "response"; readonly response: ResponsesResult }
  | {
      readonly status: "reconcile";
      readonly reason: "provider-intent" | "provider-outcome";
      readonly response?: ResponsesResult;
    }
> {
  try {
    const intent = await input.journal.recordIntent(input.scope, input.requestId, {
      kind: "responses-file-turn",
      phase: input.phase,
      accountId: input.selection.accountId,
      model: input.selection.model,
      body: input.body,
    });
    if (!intent.created) return { status: "reconcile", reason: "provider-intent" };
  } catch {
    return { status: "reconcile", reason: "provider-intent" };
  }

  let response: ResponsesResult;
  try {
    response = input.fetcher
      ? await requestResponses({ selection: input.selection, body: input.body }, input.fetcher)
      : await requestResponses({ selection: input.selection, body: input.body });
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
