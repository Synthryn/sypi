import { servesScope, type DispatchState } from "./dispatch-state.ts";
import type { CommandOwner, CommandDispatch } from "./dispatch.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type {
  PluginHostJson,
  PluginHostInstance,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import type { SubmittedTurn, TurnUsage } from "./turn-service.ts";
import type { Delegation, ChildDelegationResult } from "./child-service.ts";
import { EffectRefusal } from "./effects.ts";
import { randomUUID } from "node:crypto";
import type { PluginInvocationResult } from "./process-host.ts";

export function invokeCommand(
  d: DispatchState,
  reference: ContributionReference,
  input: PluginHostJson,
  ownerInput: CommandOwner,
  submit?: (
    text: string,
    signal: AbortSignal,
    instance: PluginHostInstance,
    scope: PluginHostScope,
    role: ModelRole | undefined,
    usage: TurnUsage,
  ) => Promise<SubmittedTurn>,
  delegate?: (
    request: Delegation,
    signal: AbortSignal,
    instance: PluginHostInstance,
    contributionId: string,
  ) => Promise<ChildDelegationResult>,
): CommandDispatch {
  const owner = structuredClone(ownerInput);
  const generation = d.generations.current();
  const record = d.registry
    .discover()
    .find((item) => item.registrationId === reference.registrationId);
  if (!record || record.descriptor.kind !== "command")
    throw new EffectRefusal("undeclared-contribution");
  if (
    record.revision !== reference.expectedRevision ||
    !generation.bindings.some(({ instance }) =>
      d.registry.ownedBy(record.registrationId, instance.instanceId),
    )
  )
    throw new EffectRefusal("revision-conflict");
  const descriptor = record.descriptor;
  const candidates = [...d.hosts.values()].filter(
    (binding) =>
      d.generations.selects(binding.instance, generation) &&
      binding.instance.profileId === owner.profileId &&
      servesScope(binding, owner) &&
      binding.instance.runtimeId === owner.identity.runtimeId &&
      d.registry.ownedBy(record.registrationId, binding.instance.instanceId) &&
      binding.instance.package.digest === record.package.digest &&
      d.generations.declares(binding.instance, descriptor) &&
      binding.eligible(record),
  );
  const binding = candidates.length === 1 ? candidates[0] : undefined;
  if (!binding) throw new EffectRefusal("not-authorized");
  if (
    d.registry
      .discover()
      .some(
        (item) =>
          item.registrationId !== record.registrationId &&
          generation.bindings.some(({ instance }) =>
            d.registry.ownedBy(item.registrationId, instance.instanceId),
          ) &&
          item.descriptor.kind === "command" &&
          item.descriptor.name === descriptor.name &&
          d.discover(owner).some((visible) => visible.registrationId === item.registrationId),
      )
  )
    throw new EffectRefusal("undeclared-contribution");
  const submission = JSON.stringify([owner.identity, owner.clientId, owner.submissionId]);
  if (d.submissions.has(submission)) throw new EffectRefusal("occurrence-conflict");
  const contributionOwner = {
    instanceId: binding.instance.instanceId,
    generation: binding.instance.generation,
    package: binding.instance.package,
  };
  const metadata = d.registry.retainMetadata(contributionOwner, reference);
  if (!metadata) throw new EffectRefusal("revision-conflict");
  const operationId = randomUUID();
  const invocationId = randomUUID();
  const lease = d.generations.acquire(binding.instance.generation, "invocation", invocationId);
  const releaseSubmission = submit
    ? d.turns.bindSubmission(operationId, (text, signal, role, usage) =>
        submit(text, signal, binding.instance, scope, role, usage),
      )
    : undefined;
  const delegated = new Set<Promise<ChildDelegationResult>>();
  const releaseDelegate = delegate
    ? d.children.bindCommand(operationId, (request, signal) => {
        const done = delegate(request, signal, binding.instance, descriptor.contributionId);
        delegated.add(done);
        return done;
      })
    : undefined;
  const scope: PluginHostScope = {
    ...owner.identity,
    profileId: owner.profileId,
    configRevision: owner.configRevision,
    generation: binding.instance.generation,
    runId: randomUUID(),
    operationId,
  };
  d.operations.set(operationId, {
    owner,
    scope,
    registryLease: lease.id,
    instanceId: binding.instance.instanceId,
    contributionId: descriptor.contributionId,
  });
  d.submissions.add(submission);
  d.commandOperations.add(operationId);
  let settle!: () => void;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  d.loopSettlements.set(operationId, {
    done,
    settle,
    cancel: () => binding.host.cancel(invocationId, scope),
  });
  let completed: Promise<PluginInvocationResult>;
  const release = () => {
    settle();
    d.loopSettlements.delete(operationId);
    d.commandOperations.delete(operationId);
    d.retireOperation(operationId);
    d.settled();
    releaseSubmission?.();
    releaseDelegate?.();
    d.registry.releaseMetadata(contributionOwner, metadata);
    lease.release();
  };
  try {
    completed = binding.host
      .invoke(
        invocationId,
        scope,
        descriptor.handler,
        { commandId: descriptor.contributionId, arguments: input },
        submit || delegate ? 120000 : 10000,
      )
      .then(
        async (result) => {
          await Promise.allSettled(delegated);
          release();
          if (result.status !== "unknown" || result.reason !== undefined) return result;
          const reason = await binding.host.lostReason();
          return reason === undefined ? result : { ...result, reason };
        },
        async (error: unknown) => {
          await Promise.allSettled(delegated);
          release();
          throw error;
        },
      );
  } catch (error) {
    release();
    throw error;
  }
  return {
    status: "admitted",
    operationId,
    invocationId,
    package: binding.instance.package,
    completed,
  };
}
