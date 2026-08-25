export type ToolCallArguments = Readonly<Record<string, unknown>>;

export interface ToolCallPresentationIdentity {
  /** Stable visual identity; unlike provider call ids, this never changes across stream deltas. */
  readonly presentationId: string;
  readonly toolName: string;
  readonly currentCallId: string;
  readonly callIds: readonly string[];
}

interface ToolCallPresentationBase {
  readonly identity: ToolCallPresentationIdentity;
  /** The component that first claimed this call remains its sole rendering owner. */
  readonly ownerId: string;
  readonly arguments: ToolCallArguments;
}

export type ToolCallPresentation<TResult = unknown> = ToolCallPresentationBase &
  (
    | { readonly phase: "partial-arguments" }
    | { readonly phase: "running" }
    | { readonly phase: "partial-result"; readonly result: TResult }
    | { readonly phase: "completed"; readonly result: TResult }
    | { readonly phase: "error"; readonly result: TResult }
  );

export interface ToolCallPresentationSeed {
  readonly presentationId: string;
  readonly callId: string;
  readonly toolName: string;
  readonly ownerId: string;
  readonly arguments: ToolCallArguments;
}

export type ToolCallPresentationUpdate<TResult> =
  | { readonly type: "arguments"; readonly arguments: ToolCallArguments }
  | {
      readonly type: "execution-started";
      readonly arguments?: ToolCallArguments;
    }
  | { readonly type: "partial-result"; readonly result: TResult }
  | { readonly type: "completed"; readonly result: TResult }
  | { readonly type: "error"; readonly result: TResult }
  | { readonly type: "call-id-changed"; readonly callId: string };

export type ToolCallOwnerClaim =
  | { readonly disposition: "owned"; readonly ownerId: string; readonly shouldRender: true }
  | { readonly disposition: "suppressed"; readonly ownerId: string; readonly shouldRender: false };

export type AssistantStreamPresentation<TResult = unknown> =
  | { readonly kind: "transient-assistant-text"; readonly text: string }
  | { readonly kind: "structured-tool-call"; readonly call: ToolCallPresentation<TResult> };

export function createToolCallPresentation<TResult = unknown>(
  seed: ToolCallPresentationSeed,
): ToolCallPresentation<TResult> {
  return {
    phase: "partial-arguments",
    identity: {
      presentationId: seed.presentationId,
      toolName: seed.toolName,
      currentCallId: seed.callId,
      callIds: [seed.callId],
    },
    ownerId: seed.ownerId,
    arguments: seed.arguments,
  };
}

export function claimToolCallOwner<TResult>(
  call: ToolCallPresentation<TResult>,
  candidateOwnerId: string,
): ToolCallOwnerClaim {
  if (candidateOwnerId === call.ownerId) {
    return { disposition: "owned", ownerId: call.ownerId, shouldRender: true };
  }
  return { disposition: "suppressed", ownerId: call.ownerId, shouldRender: false };
}

export function matchesToolCallPresentation<TResult>(
  call: ToolCallPresentation<TResult>,
  reference: { readonly presentationId?: string; readonly callId?: string },
): boolean {
  if (reference.presentationId !== undefined) {
    return reference.presentationId === call.identity.presentationId;
  }
  return reference.callId !== undefined && call.identity.callIds.includes(reference.callId);
}

function isTerminal<TResult>(call: ToolCallPresentation<TResult>): boolean {
  return call.phase === "completed" || call.phase === "error";
}

function updateArguments<TResult>(
  call: ToolCallPresentation<TResult>,
  args: ToolCallArguments,
): ToolCallPresentation<TResult> {
  return { ...call, arguments: args };
}

function changeCallId<TResult>(
  call: ToolCallPresentation<TResult>,
  callId: string,
): ToolCallPresentation<TResult> {
  if (callId === call.identity.currentCallId) return call;
  const callIds = call.identity.callIds.includes(callId)
    ? call.identity.callIds
    : [...call.identity.callIds, callId];
  return {
    ...call,
    identity: { ...call.identity, currentCallId: callId, callIds },
  };
}

/** Terminal calls are immutable so cumulative stream snapshots cannot recreate live state. */
export function updateToolCallPresentation<TResult>(
  call: ToolCallPresentation<TResult>,
  update: ToolCallPresentationUpdate<TResult>,
): ToolCallPresentation<TResult> {
  if (isTerminal(call)) return call;

  switch (update.type) {
    case "arguments":
      return updateArguments(call, update.arguments);
    case "execution-started": {
      const started = update.arguments ? updateArguments(call, update.arguments) : call;
      return started.phase === "partial-arguments" ? { ...started, phase: "running" } : started;
    }
    case "partial-result":
      return { ...call, phase: "partial-result", result: update.result };
    case "completed":
      return { ...call, phase: "completed", result: update.result };
    case "error":
      return { ...call, phase: "error", result: update.result };
    case "call-id-changed":
      return changeCallId(call, update.callId);
    default:
      return update satisfies never;
  }
}

export function transientAssistantText(text: string): AssistantStreamPresentation<never> {
  return { kind: "transient-assistant-text", text };
}

export function structuredToolCall<TResult>(
  call: ToolCallPresentation<TResult>,
): AssistantStreamPresentation<TResult> {
  return { kind: "structured-tool-call", call };
}
