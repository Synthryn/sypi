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
import type { Journal, JournalScope } from "../storage/journal.ts";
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
      readonly reason:
        | "provider-intent"
        | "provider-outcome"
        | "tool-outcome"
        | "session-suspended";
      readonly responses: readonly ResponsesResult[];
      readonly toolResults: readonly FileTurnToolResult[];
    };

const INITIAL_REQUEST_ID = "__sypi_file_turn_provider_initial__";
const CONTINUATION_REQUEST_ID = "__sypi_file_turn_provider_continuation__";
const LOOP_REQUEST_PREFIX = "__sypi_file_loop_provider_round_";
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

type FileTurnMode = "bounded" | "loop";

interface ActiveTurn {
  readonly journal: Journal;
  readonly selection: ResponsesSelection;
  readonly mode: FileTurnMode;
  readonly maxModelRequests: number;
  readonly promise: Promise<AdmittedResponsesFileTurnResult>;
}

interface SessionTurns {
  tail: Promise<void>;
  suspended: boolean;
}

const activeTurns = new WeakMap<AdmittedSubmission["admission"], ActiveTurn>();
// ponytail: process-local FIFO only; cross-process ownership needs a durable admission owner.
const sessionTurns = new WeakMap<Journal, Map<string, SessionTurns>>();

function isObject(value: ControlValue): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactKeys(value: ControlObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function toolCallBatch(
  calls: readonly ResponsesToolCall[],
  completedCallIds: ReadonlySet<string> = new Set(),
):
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
      completedCallIds.has(call.callId) ||
      call.callId === INITIAL_REQUEST_ID ||
      call.callId === CONTINUATION_REQUEST_ID ||
      call.callId.startsWith(LOOP_REQUEST_PREFIX)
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

function snapshotScope(scope: JournalScope): JournalScope {
  return Object.freeze({
    identity: Object.freeze({ ...scope.identity }),
    clientId: scope.clientId,
    submissionId: scope.submissionId,
  });
}

function sessionKey(scope: JournalScope): string {
  return JSON.stringify([
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
  ]);
}

function suspendedResult(): AdmittedResponsesFileTurnResult {
  return result("reconciliation-required", {
    reason: "session-suspended",
    responses: Object.freeze([]),
    toolResults: Object.freeze([]),
  });
}

/** Runs one admitted message, one complete file-tool batch and one provider continuation. */
export function runAdmittedResponsesFileTurn(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ResponsesSelection;
  readonly journal: Journal;
  readonly fetcher?: typeof fetch;
}): Promise<AdmittedResponsesFileTurnResult> {
  return runFileTurn(input, "bounded", 2);
}

/** Runs admitted file-tool batches until a final reply or the trusted request ceiling. */
export function runAdmittedResponsesFileLoop(input: {
  readonly admitted: AdmittedSubmission;
  readonly selection: ResponsesSelection;
  readonly journal: Journal;
  readonly maxModelRequests: number;
  readonly fetcher?: typeof fetch;
}): Promise<AdmittedResponsesFileTurnResult> {
  const maxModelRequests = input.maxModelRequests;
  if (!Number.isSafeInteger(maxModelRequests) || maxModelRequests < 1) {
    throw new TypeError("maximum model requests must be a positive safe integer");
  }
  return runFileTurn(input, "loop", maxModelRequests);
}

function runFileTurn(
  input: {
    readonly admitted: AdmittedSubmission;
    readonly selection: ResponsesSelection;
    readonly journal: Journal;
    readonly fetcher?: typeof fetch;
  },
  mode: FileTurnMode,
  maxModelRequests: number,
): Promise<AdmittedResponsesFileTurnResult> {
  const admitted = input.admitted;
  const journal = input.journal;
  const fetcher = input.fetcher;
  const selection = Object.freeze({
    accountId: input.selection.accountId,
    apiKey: input.selection.apiKey,
    model: input.selection.model,
  });
  const existing = activeTurns.get(admitted.admission);
  if (existing) {
    if (
      existing.journal === journal &&
      existing.mode === mode &&
      existing.maxModelRequests === maxModelRequests &&
      sameSelection(existing.selection, selection)
    ) {
      return existing.promise;
    }
    return existing.promise.then((previous) =>
      result("reconciliation-required", {
        reason: "provider-intent",
        responses: previous.responses,
        toolResults: previous.toolResults,
      }),
    );
  }

  let sessions = sessionTurns.get(journal);
  if (!sessions) {
    sessions = new Map();
    sessionTurns.set(journal, sessions);
  }
  const key = sessionKey(admitted.admission.scope);
  let session = sessions.get(key);
  if (!session) {
    session = { tail: Promise.resolve(), suspended: false };
    sessions.set(key, session);
  }

  const promise = session.suspended
    ? Promise.resolve(suspendedResult())
    : session.tail.then(async () => {
        if (session.suspended) return suspendedResult();
        const turn = await executeTurn(
          admitted,
          selection,
          journal,
          fetcher,
          mode,
          maxModelRequests,
        );
        if (turn.status === "continuation-required" || turn.status === "reconciliation-required") {
          session.suspended = true;
        }
        return turn;
      });
  const tail = promise.then(
    () => {
      if (session.tail === tail && !session.suspended) sessions.delete(key);
      return undefined;
    },
    () => {
      session.suspended = true;
      return undefined;
    },
  );
  session.tail = tail;
  activeTurns.set(admitted.admission, {
    journal,
    selection,
    mode,
    maxModelRequests,
    promise,
  });
  return promise;
}

async function executeTurn(
  admitted: AdmittedSubmission,
  selection: ResponsesSelection,
  journal: Journal,
  fetcher: typeof fetch | undefined,
  mode: FileTurnMode,
  maxModelRequests: number,
): Promise<AdmittedResponsesFileTurnResult> {
  const admission = admitted.admission;
  const scope = snapshotScope(admission.scope);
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
  const toolResults: FileTurnToolResult[] = [];
  const responses: ResponsesResult[] = [];
  const completedCallIds = new Set<string>();
  let currentInput: ControlValue[] = canonicalInput;

  for (let roundNumber = 1; roundNumber <= maxModelRequests; roundNumber++) {
    const bounded = mode === "bounded";
    const requestId = bounded
      ? roundNumber === 1
        ? INITIAL_REQUEST_ID
        : CONTINUATION_REQUEST_ID
      : `${LOOP_REQUEST_PREFIX}${roundNumber}__`;
    const round = await requestRound({
      journal,
      scope,
      requestId,
      phase: bounded ? (roundNumber === 1 ? "initial" : "continuation") : "loop-round",
      selection,
      body: freezeTree({ input: currentInput, tools: TOOL_DEFINITIONS }),
      ...(fetcher === undefined ? {} : { fetcher }),
    });
    if (round.status === "reconcile") {
      if (round.response) responses.push(round.response);
      return result("reconciliation-required", {
        reason: round.reason,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const response = round.response;
    responses.push(response);
    if (response.status !== "completed") {
      return result("provider-failed", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    if (response.toolCalls.length === 0) {
      return result("completed", {
        text: response.text,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    // The legacy bounded API leaves a second tool batch for an explicit continuation.
    if (bounded && roundNumber === maxModelRequests) {
      return result("continuation-required", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }

    const batch = toolCallBatch(response.toolCalls, completedCallIds);
    if (batch.status !== "valid") {
      return result("invalid-tool-batch", {
        reason: batch.reason,
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    const providerOutput = responseOutput(response);
    if (!providerOutput) {
      return result("reconciliation-required", {
        reason: "provider-outcome",
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
    for (const call of batch.calls) completedCallIds.add(call.callId);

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
          responses: Object.freeze(responses),
          toolResults: Object.freeze(toolResults),
        });
      }
      toolResults.push(Object.freeze({ callId: call.callId, result: toolResult }));
      if (toolResult.status === "reconcile") {
        return result("reconciliation-required", {
          reason: "tool-outcome",
          responses: Object.freeze(responses),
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

    currentInput = freezeTree([...currentInput, ...providerOutput, ...outputs]);
    if (roundNumber === maxModelRequests) {
      return result("continuation-required", {
        responses: Object.freeze(responses),
        toolResults: Object.freeze(toolResults),
      });
    }
  }

  return result("continuation-required", {
    responses: Object.freeze(responses),
    toolResults: Object.freeze(toolResults),
  });
}

async function requestRound(input: {
  readonly journal: Journal;
  readonly scope: AdmittedSubmission["admission"]["scope"];
  readonly requestId: string;
  readonly phase: "initial" | "continuation" | "loop-round";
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
