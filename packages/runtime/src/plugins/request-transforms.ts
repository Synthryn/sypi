import { randomUUID } from "node:crypto";
import {
  capturePluginHookOutput,
  isPluginHookInput,
  type PluginControllerInput,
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
import type { PluginEventPublisher } from "./hooks.ts";

type Admitted = NonNullable<ClientSubmitResult["admitted"]>;
type Binding = NonNullable<Admitted["customization"]>["bindings"][number];
type Phase = "message.before_request" | "model.before_request" | "tool.before_effect";

/** Bounded wait for one transform; a slow hook aborts its phase rather than being skipped. */
const REQUEST_TRANSFORM_DEADLINE_MS = 5_000;

/**
 * A transform refused or failed. Requests are not sent and tools do not run; there is no
 * silent fallback to the untransformed value.
 */
export class RequestTransformRefusal extends Error {
  readonly phase: Phase;
  readonly reason: "refused" | "failed";
  /** A refused tool call: who stopped it and what they said (bounded, not yet redacted). */
  readonly by:
    | { readonly packageId: string; readonly source: string; readonly message: string }
    | undefined;
  constructor(phase: Phase, reason: "refused" | "failed", by?: RequestTransformRefusal["by"]) {
    super(
      reason === "refused"
        ? `A plugin ${phase} transform refused this operation.`
        : `A plugin ${phase} transform failed; the operation was not run.`,
    );
    this.phase = phase;
    this.reason = reason;
    this.by = by;
  }
}

interface BoundTransform {
  /** The package's display name: what the user is told stopped the request. */
  readonly source: string;
  readonly origin: string;
  readonly packageId: string;
  readonly run: (
    input: PluginTransformInput | PluginControllerInput,
    signal?: AbortSignal,
  ) => Promise<unknown>;
}
const transforms = new WeakMap<Admitted, Record<Phase, BoundTransform[]>>();
/** The `run.before_settle` controllers of a root run, in the admission's captured order. */
const settlers = new WeakMap<Admitted, BoundTransform[]>();
const settleEvents = new WeakMap<Admitted, Pick<PluginEventPublisher, "idle">>();
/** How long a turn waits for observers to hear what happened before asking whether it may end. */
const OBSERVER_DRAIN_MS = 3_000;
/** A turn-end hook may run commands; the plugin is given this long to answer. */
const SETTLE_DEADLINE_MS = 30_000;
const refusals = new WeakMap<Admitted, string>();
const MAX_REFUSAL_REASON = 200;
/** A refused tool call shows its refusal on a card, which has room for more than the request notice. */
const MAX_CARD_MESSAGE = 400;

/**
 * What a request hook said when it kept a request from going out, attributed to its package and
 * taken once: the failed turn shows it instead of a wording about the session itself.
 */
export function takeRequestRefusal(admitted: Admitted): string | undefined {
  const text = refusals.get(admitted);
  refusals.delete(admitted);
  return text;
}

/** Absence leaves every request and tool call exactly as built by the core. */
export function bindRequestTransforms(
  admitted: Admitted,
  dispatcher: PluginCommandDispatcher,
  events?: Pick<PluginEventPublisher, "idle">,
): void {
  const runId = admitted.execution.runId;
  const selected: Record<Phase, Binding[]> = {
    "message.before_request": [],
    "model.before_request": [],
    "tool.before_effect": [],
  };
  // Bindings are already in the admission's captured execution order.
  const controllers: Binding[] = [];
  for (const binding of admitted.customization?.bindings ?? []) {
    const descriptor = dispatcher.customizationDescriptor(runId, {
      registrationId: binding.registrationId,
      expectedRevision: binding.revision,
    });
    if (descriptor?.kind === "controller") controllers.push(binding);
    if (descriptor?.kind !== "transforming-hook" || descriptor.phase === "tool.after_result")
      continue;
    selected[descriptor.phase].push(binding);
  }
  if (Object.values(selected).every((list) => list.length === 0) && controllers.length === 0)
    return;
  const graph = (() => {
    try {
      return dispatcher.generations.current().graph;
    } catch {
      return undefined;
    }
  })();
  const packages = graph?.packages ?? [];
  const owner = {
    identity: admitted.admission.scope.identity,
    profileId: admitted.execution.profileId,
    configRevision: admitted.execution.configRevision,
    clientId: admitted.admission.scope.clientId,
    submissionId: admitted.admission.scope.submissionId,
    admittedConfig: admitted.admission.profile as unknown as PluginHostJson,
    // Hooks may refresh their own panels and status, keep their own saved state, read the run's
    // tool list and ask the background model a question; the dispatcher refuses everything else.
    permissionCeiling: [
      "presentation.publish",
      "state.read",
      "state.write",
      "tool.catalog",
      "model.background",
    ] as const,
  };
  const invoke = (binding: Binding, settle: boolean): BoundTransform => ({
    origin: binding.key.origin,
    packageId: binding.key.packageId,
    source:
      packages.find(
        ({ review: { manifest } }) =>
          manifest.identity.origin === binding.key.origin &&
          manifest.identity.id === binding.key.packageId,
      )?.review.manifest.displayName ?? binding.key.packageId,
    run: async (input, signal) => {
      const deadline = AbortSignal.timeout(
        settle ? SETTLE_DEADLINE_MS : REQUEST_TRANSFORM_DEADLINE_MS,
      );
      const outcome = await dispatcher.invokeCustomization(
        { registrationId: binding.registrationId, expectedRevision: binding.revision },
        input as unknown as PluginHostJson,
        owner,
        runId,
        settle ? "settle" : "transform",
        signal ? AbortSignal.any([signal, deadline]) : deadline,
        undefined,
        settle ? SETTLE_DEADLINE_MS : undefined,
      );
      if (outcome.status !== "completed") throw new Error("transform did not complete");
      return outcome.output;
    },
  });
  // A child run never settles on a plugin's say-so: only the user's own turn can be kept going.
  if (runScopeOf(admitted).kind === "root" && controllers.length > 0) {
    settlers.set(
      admitted,
      controllers.map((binding) => invoke(binding, true)),
    );
    if (events) settleEvents.set(admitted, events);
  }
  transforms.set(admitted, {
    "message.before_request": selected["message.before_request"].map((binding) =>
      invoke(binding, false),
    ),
    "model.before_request": selected["model.before_request"].map((binding) =>
      invoke(binding, false),
    ),
    "tool.before_effect": selected["tool.before_effect"].map((binding) => invoke(binding, false)),
  });
}

function scopeOf(admitted: Admitted, operationId: string): PluginHostScope {
  return {
    ...admitted.admission.scope.identity,
    ...admitted.execution,
    operationId,
  };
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
    // A hook that did not answer cleanly still keeps the request back; the user is told which one.
    const failed = () => {
      if (phase !== "tool.before_effect")
        refusals.set(
          admitted,
          `Stopped by ${transform.source}: its hook failed, so nothing was sent.`,
        );
      return new RequestTransformRefusal(
        phase,
        "failed",
        phase === "tool.before_effect"
          ? {
              packageId: transform.packageId,
              source: transform.source,
              message: "its hook failed, so the call was not run.",
            }
          : undefined,
      );
    };
    // A stopped turn starts no further hooks; the dispatcher cancels the one in flight.
    if (signal?.aborted) throw new RequestTransformRefusal(phase, "failed");
    const request = input(scopeOf(admitted, operationId), current);
    // Values outside the hook contract (for example oversized text) are never delivered.
    if (!isPluginHookInput(request)) throw failed();
    let output: unknown;
    try {
      output = capturePluginHookOutput(request, await transform.run(request, signal));
    } catch {
      throw signal?.aborted ? new RequestTransformRefusal(phase, "failed") : failed();
    }
    if (!output || typeof output !== "object" || !("status" in output)) throw failed();
    if (output.status === "unchanged") continue;
    if (output.status === "refused") {
      const said = ("message" in output && typeof output.message === "string" ? output.message : "")
        .replace(/\s+/gu, " ")
        .trim();
      if (phase !== "tool.before_effect")
        refusals.set(
          admitted,
          `Stopped by ${transform.source}: ${said === "" ? "it refused this request." : said.slice(0, MAX_REFUSAL_REASON)}`,
        );
      throw new RequestTransformRefusal(
        phase,
        "refused",
        phase === "tool.before_effect"
          ? {
              packageId: transform.packageId,
              source: transform.source,
              message: said.slice(0, MAX_CARD_MESSAGE) || "it refused this call.",
            }
          : undefined,
      );
    }
    if (output.status !== "replaced" || !("value" in output)) throw failed();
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

export function hasSettleControllers(admitted: Admitted): boolean {
  return (settlers.get(admitted)?.length ?? 0) > 0;
}

/** A plugin's request that the agent carry on instead of settling. */
interface SettleContinuation {
  readonly instruction: string;
  /** Why, in the plugin's words, for the transcript marker. */
  readonly reason: string;
  /** The package's display name. */
  readonly source: string;
  readonly origin: string;
  readonly packageId: string;
}

/** A controller that could not be asked, so the turn ended without its say. */
interface SettleSkipped {
  readonly source: string;
  readonly why: string;
}

/**
 * Asks each `run.before_settle` controller, in order, whether the turn may settle; the first that
 * wants more work wins. A controller that fails, times out or answers badly lets the turn settle
 * (a broken plugin never keeps a turn open), but it is reported in `skipped` so the person is told.
 * Observers are given a bounded wait to hear the turn's events first, so the controller sees them.
 */
export async function consultSettleControllers(
  admitted: Admitted,
  requestId: string,
  continuations: number,
  signal?: AbortSignal,
): Promise<{ next?: SettleContinuation; skipped: SettleSkipped[] }> {
  const skipped: SettleSkipped[] = [];
  const events = settleEvents.get(admitted);
  const heard = events === undefined || (await events.idle(OBSERVER_DRAIN_MS, signal));
  for (const [ordinal, controller] of (settlers.get(admitted) ?? []).entries()) {
    if (signal?.aborted) return { skipped };
    const skip = (why: string) => skipped.push({ source: controller.source, why });
    const continuationId = randomUUID();
    const request: PluginControllerInput = {
      phase: "run.before_settle",
      scope: scopeOf(admitted, continuationId),
      cause: { kind: "provider-complete", requestId },
      continuationId,
      depth: Math.min(continuations, 8),
      ordinal: Math.min(ordinal, 32),
    };
    if (!isPluginHookInput(request)) {
      skip("its request could not be built");
      continue;
    }
    // Asking while observers are still busy would be refused as reentry: say why, do not guess.
    if (!heard) {
      skip("it was still processing earlier events");
      continue;
    }
    let output: unknown;
    try {
      output = capturePluginHookOutput(request, await controller.run(request, signal));
    } catch {
      if (!signal?.aborted) skip("it did not answer in time or failed");
      continue;
    }
    if (
      output !== null &&
      typeof output === "object" &&
      "decision" in output &&
      output.decision === "continue" &&
      "instruction" in output &&
      typeof output.instruction === "string"
    ) {
      const said = "reason" in output && typeof output.reason === "string" ? output.reason : "";
      const reason = (said || output.instruction).replace(/\s+/gu, " ").trim();
      return {
        next: {
          instruction: output.instruction,
          reason: reason.slice(0, MAX_REFUSAL_REASON),
          source: controller.source,
          origin: controller.origin,
          packageId: controller.packageId,
        },
        skipped,
      };
    }
  }
  return { skipped };
}
