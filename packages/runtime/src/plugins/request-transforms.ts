import {
  capturePluginHookOutput,
  isPluginHookInput,
  type PluginHookTool,
  type PluginRunScope,
  type PluginTextMessage,
  type PluginTransformInput,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import type {
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { PluginCommandDispatcher } from "./dispatch.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Binding = NonNullable<Admitted["customization"]>["bindings"][number];
type Phase = "message.before_request" | "model.before_request" | "tool.before_effect";

/** Bounded wait for one transform; a slow hook aborts its phase rather than being skipped. */
export const REQUEST_TRANSFORM_DEADLINE_MS = 5_000;

/**
 * A transform refused or failed. Requests are not sent and tools do not run; there is no
 * silent fallback to the untransformed value.
 */
export class RequestTransformRefusal extends Error {
  readonly phase: Phase;
  readonly reason: "refused" | "failed";
  constructor(phase: Phase, reason: "refused" | "failed") {
    super(
      reason === "refused"
        ? `A plugin ${phase} transform refused this operation.`
        : `A plugin ${phase} transform failed; the operation was not run.`,
    );
    this.phase = phase;
    this.reason = reason;
  }
}

type Transform = (input: PluginTransformInput, signal?: AbortSignal) => Promise<unknown>;
const transforms = new WeakMap<Admitted, Record<Phase, Transform[]>>();

/** Absence leaves every request and tool call exactly as built by the core. */
export function bindRequestTransforms(
  admitted: Admitted,
  dispatcher: PluginCommandDispatcher,
): void {
  const runId = admitted.execution.runId;
  const selected: Record<Phase, Binding[]> = {
    "message.before_request": [],
    "model.before_request": [],
    "tool.before_effect": [],
  };
  // Bindings are already in the admission's captured execution order.
  for (const binding of admitted.customization?.bindings ?? []) {
    const descriptor = dispatcher.customizationDescriptor(runId, {
      registrationId: binding.registrationId,
      expectedRevision: binding.revision,
    });
    if (descriptor?.kind !== "transforming-hook" || descriptor.phase === "tool.after_result")
      continue;
    selected[descriptor.phase].push(binding);
  }
  if (Object.values(selected).every((list) => list.length === 0)) return;
  const owner = {
    identity: admitted.admission.scope.identity,
    profileId: admitted.execution.profileId,
    configRevision: admitted.execution.configRevision,
    clientId: admitted.admission.scope.clientId,
    submissionId: admitted.admission.scope.submissionId,
    admittedConfig: admitted.admission.profile as unknown as PluginHostJson,
    permissionCeiling: [],
  };
  const invoke =
    (binding: Binding): Transform =>
    async (input, signal) => {
      const deadline = AbortSignal.timeout(REQUEST_TRANSFORM_DEADLINE_MS);
      const outcome = await dispatcher.invokeCustomization(
        { registrationId: binding.registrationId, expectedRevision: binding.revision },
        input as unknown as PluginHostJson,
        owner,
        runId,
        "transform",
        signal ? AbortSignal.any([signal, deadline]) : deadline,
      );
      if (outcome.status !== "completed") throw new Error("transform did not complete");
      return outcome.output;
    };
  transforms.set(admitted, {
    "message.before_request": selected["message.before_request"].map(invoke),
    "model.before_request": selected["model.before_request"].map(invoke),
    "tool.before_effect": selected["tool.before_effect"].map(invoke),
  });
}

function scopeOf(admitted: Admitted, operationId: string): PluginHostScope {
  return {
    ...admitted.admission.scope.identity,
    ...admitted.execution,
    operationId,
  } as PluginHostScope;
}

/** A child run is told apart from the user's run by its admission, never by what it was asked. */
function runScopeOf(admitted: Admitted): PluginRunScope {
  const role = admitted.admission.receipt.queue?.enqueue.child?.snapshot.role;
  return role === undefined
    ? { kind: "root" }
    : {
        kind: "child",
        owner: {
          origin: role.origin,
          packageId: role.packageId,
          contributionId: role.contributionId,
        },
      };
}

async function apply<T>(
  admitted: Admitted,
  phase: Phase,
  operationId: string,
  input: (scope: PluginHostScope, current: T) => PluginTransformInput,
  read: (value: Record<string, unknown>) => T,
  initial: T,
  signal?: AbortSignal,
): Promise<T> {
  const list = transforms.get(admitted)?.[phase] ?? [];
  let current = initial;
  for (const transform of list) {
    // A stopped turn starts no further hooks; the dispatcher cancels the one in flight.
    if (signal?.aborted) throw new RequestTransformRefusal(phase, "failed");
    const request = input(scopeOf(admitted, operationId), current);
    // Values outside the hook contract (for example oversized text) are never delivered.
    if (!isPluginHookInput(request)) throw new RequestTransformRefusal(phase, "failed");
    let output: unknown;
    try {
      output = capturePluginHookOutput(request, await transform(request, signal));
    } catch {
      throw new RequestTransformRefusal(phase, "failed");
    }
    if (!output || typeof output !== "object" || !("status" in output))
      throw new RequestTransformRefusal(phase, "failed");
    if (output.status === "unchanged") continue;
    if (output.status === "refused") throw new RequestTransformRefusal(phase, "refused");
    if (output.status !== "replaced" || !("value" in output))
      throw new RequestTransformRefusal(phase, "failed");
    current = read(output.value as Record<string, unknown>);
  }
  return current;
}

/** Applies message transforms in order; ids and roles are fixed by the contract check. */
export function transformRequestMessages(
  admitted: Admitted,
  requestId: string,
  messages: readonly PluginTextMessage[],
  signal?: AbortSignal,
): Promise<readonly PluginTextMessage[]> {
  return apply(
    admitted,
    "message.before_request",
    requestId,
    (scope, current) => ({
      phase: "message.before_request",
      scope,
      run: runScopeOf(admitted),
      messages: current,
    }),
    (value) => value["messages"] as readonly PluginTextMessage[],
    messages,
    signal,
  );
}

export function transformRequestInstructions(
  admitted: Admitted,
  requestId: string,
  instructions: readonly string[],
  signal?: AbortSignal,
): Promise<readonly string[]> {
  return apply(
    admitted,
    "model.before_request",
    requestId,
    (scope, current) => ({
      phase: "model.before_request",
      scope,
      run: runScopeOf(admitted),
      requestId,
      instructions: current,
    }),
    (value) => value["instructions"] as readonly string[],
    instructions,
    signal,
  );
}

/**
 * Returns the operation to execute. Kind and call identity are fixed by the contract; the
 * transformed operation still goes through normal authorization, so any approval binds to
 * what actually runs.
 */
export function transformToolCall(
  admitted: Admitted,
  batchId: string,
  tool: PluginHookTool,
  signal?: AbortSignal,
): Promise<PluginHookTool> {
  return apply(
    admitted,
    "tool.before_effect",
    tool.callId,
    (scope, current) => ({
      phase: "tool.before_effect",
      scope,
      run: runScopeOf(admitted),
      batchId,
      tool: current,
    }),
    (value) => value["tool"] as PluginHookTool,
    tool,
    signal,
  );
}

export function hasRequestTransforms(admitted: Admitted, phase: Phase): boolean {
  return (transforms.get(admitted)?.[phase].length ?? 0) > 0;
}
