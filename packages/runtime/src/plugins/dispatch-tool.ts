import { servesScope, type DispatchState } from "./dispatch-state.ts";
import type { CommandOwner } from "./dispatch.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type {
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginInvocationResult } from "./process-host.ts";
import { EffectRefusal, type EffectOccurrenceInput } from "./effects.ts";
import { matchesToolSchema } from "../../../protocol/src/plugin-customization-contract.ts";
import { randomUUID, createHash } from "node:crypto";
import { toolCallMs, consentWaitMs } from "./tool-deadlines.ts";
import { performance } from "node:perf_hooks";
import { pluginConsentPreparation } from "./dispatch-effects.ts";
import { toolPreview } from "./tool-preview.ts";

export async function invokeTool(
  d: DispatchState,
  reference: ContributionReference,
  input: PluginHostJson,
  ownerInput: CommandOwner,
  runId: string,
  signal?: AbortSignal,
  /** The model's id for this call; nested tool calls run under it. */
  parentCallId?: string,
  /** Runs once the call is past approval and on its way to the plugin. */
  onDispatched?: () => void,
): Promise<PluginInvocationResult> {
  const owner = structuredClone(ownerInput);
  const record = d.toolRecord(owner, runId, reference);
  const consent = d.toolConsent;
  if (!record || record.descriptor.kind !== "tool" || !consent)
    throw new EffectRefusal("not-authorized");
  const descriptor = record.descriptor;
  const { preview } = descriptor;
  const args = structuredClone(input);
  if (!matchesToolSchema(descriptor.inputSchema, args))
    throw new EffectRefusal("undeclared-contribution");
  const binding = [...d.hosts.values()].find(
    (candidate) =>
      candidate.instance.profileId === owner.profileId &&
      servesScope(candidate, owner) &&
      candidate.instance.runtimeId === owner.identity.runtimeId &&
      d.registry.ownedBy(record.registrationId, candidate.instance.instanceId) &&
      candidate.eligible(record),
  );
  if (!binding) throw new EffectRefusal("not-authorized");
  const operationId = randomUUID();
  const invocationId = randomUUID();
  const lease = d.generations.acquire(record.key.generation, "invocation", invocationId);
  const scope: PluginHostScope = {
    ...owner.identity,
    profileId: owner.profileId,
    configRevision: owner.configRevision,
    generation: record.key.generation,
    runId,
    operationId,
  };
  const deadlines = d.toolDeadlines;
  const callMs = toolCallMs(deadlines, record.key.packageId, descriptor.contributionId);
  const controller = new AbortController();
  let dispatched = false;
  let settled = false;
  let releaseNested: (() => void) | undefined;
  const abort = () => {
    controller.abort();
    if (dispatched && !settled) binding.host.cancel(invocationId, scope);
  };
  const timer = setTimeout(abort, consentWaitMs(deadlines) + callMs);
  timer.unref();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  // Discovery withdrawal fences new calls; admitted work drains under its lease and live consent.
  const current = () => {
    if (controller.signal.aborted || (!dispatched && !d.toolRecord(owner, runId, reference)))
      throw new EffectRefusal("not-authorized");
  };
  const occurrence: EffectOccurrenceInput = {
    instance: binding.instance,
    identity: owner.identity,
    configRevision: owner.configRevision,
    operationId,
    runId,
    purpose: "invocation",
    permissionMode: "inherit-profile",
    requestedCapabilities: [],
    permissionCeiling: owner.permissionCeiling,
    deadline: performance.now() + consentWaitMs(deadlines),
    admittedConfig: owner.admittedConfig,
    registryLease: lease.id,
  };
  try {
    const snapshot = await consent.grants.capture(owner.profileId);
    const claim = await pluginConsentPreparation(consent.grants, consent.request)(
      {
        kind: "tool.invoke",
        toolId: descriptor.contributionId,
        revision: createHash("sha256")
          .update(JSON.stringify([record.package.digest, descriptor]))
          .digest("hex"),
        description: descriptor.description,
        arguments: args,
        ...(descriptor.consent.everyCall ? { everyCall: true as const } : {}),
      },
      {
        occurrence,
        occurrenceId: invocationId,
        actionId: operationId,
        actionRevision: record.revision,
        signal: controller.signal,
        deadline: occurrence.deadline,
        assertCurrent: current,
      },
      snapshot.epoch,
      preview &&
        (() =>
          toolPreview(d, {
            operation: {
              owner,
              scope,
              registryLease: lease.id,
              instanceId: binding.instance.instanceId,
              contributionId: descriptor.contributionId,
            },
            host: binding.host,
            handler: preview,
            input: args,
            signal: controller.signal,
          })),
    );
    current();
    if (!claim.current()) throw new EffectRefusal("not-authorized");
    d.operations.set(operationId, {
      owner,
      scope,
      registryLease: lease.id,
      instanceId: binding.instance.instanceId,
      contributionId: descriptor.contributionId,
    });
    d.toolOperations.add(operationId);
    releaseNested = parentCallId ? d.nested.bindCall(operationId, parentCallId, signal) : undefined;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    d.loopSettlements.set(operationId, { done, settle: finish, cancel: abort });
    dispatched = true;
    onDispatched?.();
    const result = await binding.host.invoke(invocationId, scope, descriptor.handler, args, callMs);
    settled = true;
    current();
    if (!claim.current() && !(await claim.revalidate())) throw new EffectRefusal("not-authorized");
    current();
    if (!claim.current()) throw new EffectRefusal("not-authorized");
    if (result.status === "completed" && !matchesToolSchema(descriptor.outputSchema, result.output))
      return {
        status: "failed",
        effects: "known",
        reason: "The tool ran, but its output does not match its declared schema",
      };
    return result;
  } catch (error) {
    if (error instanceof EffectRefusal) return { status: dispatched ? "unknown" : "cancelled" };
    // Nothing reached the plugin yet, so the call provably never ran.
    if (!dispatched)
      return {
        status: "failed",
        effects: "none",
        reason: error instanceof Error ? error.message : String(error),
      };
    throw error;
  } finally {
    releaseNested?.();
    d.loopSettlements.get(operationId)?.settle();
    d.loopSettlements.delete(operationId);
    d.toolOperations.delete(operationId);
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    d.retireOperation(operationId);
    d.settled();
    lease.release();
  }
}
