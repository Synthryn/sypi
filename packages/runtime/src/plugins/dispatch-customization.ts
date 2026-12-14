import { servesScope, type DispatchState } from "./dispatch-state.ts";
import type { CommandOwner } from "./dispatch.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type {
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { RuntimeTurnService } from "./turn-service.ts";
import type { PluginInvocationResult } from "./process-host.ts";
import { EffectRefusal } from "./effects.ts";
import { randomUUID } from "node:crypto";

/** Runs one loop, provider, transforming-hook or controller handler for an admitted run. */
export async function invokeCustomization(
  d: DispatchState,
  reference: ContributionReference,
  input: PluginHostJson,
  owner: CommandOwner,
  runId: string,
  phase: "loop" | "prepare" | "complete" | "result" | "transform" | "settle",
  signal?: AbortSignal,
  turn?: RuntimeTurnService,
  remainingMs?: number,
): Promise<PluginInvocationResult> {
  const retainedSignal = d.retainedSettlements.get(runId)?.controller.signal;
  if (retainedSignal) signal = signal ? AbortSignal.any([signal, retainedSignal]) : retainedSignal;
  const retained = d.admittedCustomizations
    .get(runId)
    ?.find(
      ({ record }) =>
        record.registrationId === reference.registrationId &&
        record.revision === reference.expectedRevision,
    );
  const record =
    retained?.record ??
    d.registry
      .discover()
      .find(
        (item) =>
          item.registrationId === reference.registrationId &&
          item.revision === reference.expectedRevision,
      );
  if (
    !record ||
    (phase === "loop"
      ? record.descriptor.kind !== "loop"
      : phase === "result"
        ? record.descriptor.kind !== "transforming-hook" ||
          record.descriptor.phase !== "tool.after_result"
        : phase === "transform"
          ? record.descriptor.kind !== "transforming-hook" ||
            record.descriptor.phase === "tool.after_result"
          : phase === "settle"
            ? record.descriptor.kind !== "controller"
            : record.descriptor.kind !== "provider")
  )
    throw new EffectRefusal("revision-conflict");
  const binding =
    retained?.binding ??
    [...d.hosts.values()].find(
      (candidate) =>
        candidate.instance.profileId === owner.profileId &&
        servesScope(candidate, owner) &&
        candidate.instance.runtimeId === owner.identity.runtimeId &&
        d.registry.ownedBy(record.registrationId, candidate.instance.instanceId) &&
        (candidate.eligible(record) ||
          [...d.loopOperations].some(
            (id) =>
              d.operations.get(id)?.scope.runId === runId &&
              d.operations.get(id)?.instanceId === candidate.instance.instanceId,
          )),
    );
  if (!binding) throw new EffectRefusal("not-authorized");
  const descriptor = record.descriptor;
  const handler =
    descriptor.kind === "loop" ||
    descriptor.kind === "transforming-hook" ||
    descriptor.kind === "controller"
      ? descriptor.handler
      : descriptor.kind === "provider"
        ? descriptor[phase === "prepare" ? "prepare" : "complete"]
        : undefined;
  if (!handler) throw new EffectRefusal("undeclared-contribution");
  const operationId = randomUUID(),
    invocationId = randomUUID();
  const lease = d.generations.acquire(record.key.generation, "invocation", invocationId);
  const scope: PluginHostScope = {
    ...owner.identity,
    profileId: owner.profileId,
    configRevision: owner.configRevision,
    generation: record.key.generation,
    runId,
    operationId,
  };
  d.operations.set(operationId, {
    owner: structuredClone(owner),
    scope,
    registryLease: lease.id,
    instanceId: binding.instance.instanceId,
    contributionId: descriptor.contributionId,
    ...(turn?.effectsAllowed ? { effectsAllowed: turn.effectsAllowed } : {}),
    ...(phase === "transform" || phase === "settle" ? { hook: true as const } : {}),
  });
  const releaseTurn = turn ? d.turns.bind(operationId, turn) : undefined;
  if (phase === "loop") d.loopOperations.add(operationId);
  if (phase === "loop" || phase === "result" || phase === "transform" || phase === "settle") {
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    d.loopSettlements.set(operationId, {
      done,
      settle,
      cancel: () => binding.host.cancel(invocationId, scope),
    });
  }
  const abort = () => binding.host.cancel(invocationId, scope);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) return { status: "cancelled" };
    return await binding.host.invoke(invocationId, scope, handler, input, remainingMs);
  } finally {
    signal?.removeEventListener("abort", abort);
    releaseTurn?.();
    d.loopSettlements.get(operationId)?.settle();
    d.loopSettlements.delete(operationId);
    d.loopOperations.delete(operationId);
    d.retireOperation(operationId);
    d.settled();
    lease.release();
  }
}
