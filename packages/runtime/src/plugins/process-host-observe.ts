import type { HostCore } from "./process-host-state.ts";
import type {
  PluginHostMethodMap,
  PluginHostJson,
} from "../../../protocol/src/plugin-host-contract.ts";
import { EffectRefusal } from "./effects.ts";
import { performance } from "node:perf_hooks";

/** Delivers one event to the package under an observation occurrence the host issues for it. */
export async function observeEvent(
  host: HostCore,
  params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
  admittedConfig?: PluginHostJson,
) {
  if (host.fenced) throw new EffectRefusal("stale-instance");
  if (!host.input.effects || !host.input.captureObservation) throw new EffectRefusal("unavailable");
  const lease = host.input.generations?.acquire(
    host.input.instance.generation,
    "callback",
    params.observationId,
  );
  let occurrenceId: string | undefined;
  try {
    const deadline = performance.now() + params.remainingMs;
    const captured = host.input.captureObservation(params, deadline, admittedConfig);
    if (
      captured.instance.instanceId !== host.input.instance.instanceId ||
      captured.instance.generation !== host.input.instance.generation ||
      captured.purpose !== "observation" ||
      captured.deadline > deadline
    )
      throw new EffectRefusal("occurrence-conflict");
    const context = params.event.context;
    const identity =
      context.kind === "operation"
        ? context.scope
        : context.kind === "session"
          ? context
          : undefined;
    occurrenceId = host.input.effects.issue({
      ...captured,
      ...(identity
        ? {
            identity: {
              runtimeId: identity.runtimeId,
              historyId: identity.historyId,
              sessionId: identity.sessionId,
            },
          }
        : {}),
    });
    host.ops.retainOccurrence(
      params.observationId,
      occurrenceId,
      params.remainingMs,
      params.subscriptionId,
    );
    const occurrence = host.occurrences.get(params.observationId);
    if (occurrence) occurrence.event = structuredClone(params.event);
    const capturedId = occurrenceId;
    const invoke = () =>
      host.ops.callback("plugin.observe", {
        ...params,
        occurrenceId: capturedId,
      });
    let result: PluginHostMethodMap["plugin.observe"]["result"];
    if (params.event.context.kind !== "operation") result = await invoke();
    else {
      const runId = params.event.context.scope.runId;
      if (params.event.phase === "run.settled" || params.event.phase === "run.stopped")
        host.callbackGuard.settle(runId);
      result = await host.callbackGuard.observer(runId, invoke);
    }
    // The plugin has replied: holding the occurrence's lease to its deadline would stall a generation drain.
    host.ops.closeOccurrence(params.observationId);
    return result;
  } catch (error) {
    if (occurrenceId) host.input.effects.close(occurrenceId);
    host.ops.closeOccurrence(params.observationId);
    throw error;
  } finally {
    lease?.release();
  }
}

export function cancelObservation(
  host: HostCore,
  observationId: string,
  reason: "overflow" | "revoked" | "disabled" | "deadline" | "disposed",
): void {
  host.ops.closeOccurrence(observationId);
  if (!host.failed)
    void host.ops
      .callback("plugin.observe.cancel", {
        instanceId: host.input.instance.instanceId,
        observationId,
        reason: reason === "overflow" ? "disposed" : reason,
      })
      .catch((error: unknown) => host.ops.fail(error));
}

/** Forwards a client's view action to the package under a client-action occurrence. */
export async function viewAction(
  host: HostCore,
  params: Omit<PluginHostMethodMap["plugin.view.action"]["params"], "occurrenceId">,
) {
  if (host.fenced) throw new EffectRefusal("stale-instance");
  if (!host.input.effects || !host.input.captureOccurrence) throw new EffectRefusal("unavailable");
  const lease = host.input.generations?.acquire(
    host.input.instance.generation,
    "callback",
    params.invocationId,
  );
  let occurrenceId: string | undefined;
  try {
    const deadline = performance.now() + params.remainingMs;
    const captured = host.input.captureOccurrence(params.scope, deadline);
    occurrenceId = host.input.effects.issue({
      ...captured,
      identity: {
        runtimeId: params.scope.runtimeId,
        historyId: params.scope.historyId,
        sessionId: params.scope.sessionId,
      },
      purpose: "client-action",
    });
    host.ops.retainOccurrence(params.invocationId, occurrenceId, params.remainingMs);
    const result = await host.ops.callback("plugin.view.action", {
      ...params,
      occurrenceId,
    });
    host.ops.closeFinishedOccurrence(params.invocationId);
    return result;
  } catch (error) {
    if (occurrenceId) host.input.effects.close(occurrenceId);
    host.ops.closeOccurrence(params.invocationId);
    throw error;
  } finally {
    lease?.release();
  }
}
