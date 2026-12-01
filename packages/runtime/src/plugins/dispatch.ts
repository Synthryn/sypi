import type { ModelRole } from "../../../protocol/src/model-controls.ts";
import {
  PluginChildBackend,
  type ChildDelegationResult,
  type Delegation,
} from "./child-service.ts";
import { PluginTurnBackend, type RuntimeTurnService } from "./turn-service.ts";
import { matchesToolSchema } from "../../../protocol/src/plugin-customization-contract.ts";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  ContributionMode,
  ContributionReference,
} from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  captureContributionDelivery,
  type ContributionDelivery,
} from "../../../protocol/src/plugin-contribution-snapshot.ts";
import type {
  PluginHostJson,
  PluginHostScope,
  PluginHostInstance,
  PluginHostEffectSpec,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  consentWaitMs,
  DEFAULT_TOOL_DEADLINES,
  toolCallMs,
  type ToolDeadlinePolicy,
} from "./tool-deadlines.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import type { GenerationLease, PluginGeneration, PluginGenerationRegistry } from "./generations.ts";
import type { ProcessPluginHost, PluginInvocationResult } from "./process-host.ts";
import {
  EffectRefusal,
  PluginEffectLedger,
  PrivateEffectState,
  consentEffect,
  type EffectAuthority,
  type EffectBackend,
  type EffectCapability,
  type EffectOccurrenceInput,
  type EffectBackendContext,
} from "./effects.ts";
import { createDesktopBackend } from "./backends/desktop.ts";
import { createOpenBackend, createWriteBackend } from "./backends/workspace-files.ts";
import {
  createJobBackend,
  createSecretBackend,
  createUrlOpenBackend,
  openableUrl,
  type PluginHostServices,
  type PluginJobRegistry,
  type SecretLookup,
} from "./host-services.ts";
import { NestedToolBackend } from "./nested-tools.ts";
import type { NetworkCredentialResolver } from "./backends/network.ts";
import type { PrivateNetworkDestinations } from "./backends/destinations.ts";
import type { PublicParams } from "../../../protocol/src/public-session-contract.ts";
import type { GrantSelector } from "../permissions/grants.ts";
import type { ApprovalConsentTarget, GrantEnforcement } from "../service/grants.ts";

export interface PluginConsentTarget extends ApprovalConsentTarget {
  target: {
    approvalId: string;
    binding: string;
    execution: ApprovalConsentTarget["execution"];
    occurrenceId: string;
    actionId: string;
    actionRevision: string;
    operation: string;
    selector: Extract<GrantSelector, { family: "plugin" }>;
  };
}

interface ToolConsentEffect {
  readonly kind: "tool.invoke";
  readonly toolId: string;
  readonly revision: string;
  readonly description: string;
  readonly arguments: PluginHostJson;
  /** Every call needs its own approval: a saved grant is never matched and none can be made. */
  readonly everyCall?: true;
}
/** Selectors describe future authority; the binding also fixes the exact single-use effect. */
export function pluginConsentPreparation(
  grants: GrantEnforcement,
  request: (
    target: PluginConsentTarget,
    context: Parameters<NonNullable<EffectAuthority["prepare"]>>[1],
  ) => Promise<boolean>,
  networkDestination?: (id: string, revision: string) => string,
  /** The text the approval dock shows for an effect, when it is more than the effect itself. */
  describe?: (effect: PluginHostEffectSpec | ToolConsentEffect) => string | undefined,
): (
  effect: PluginHostEffectSpec | ToolConsentEffect,
  context: EffectBackendContext,
  epoch: number,
) => Promise<{ epoch: number; current(): boolean; revalidate(): Promise<boolean> }> {
  return async (effect, context, epoch) => {
    const { occurrence } = context;
    const profileId = occurrence.instance.profileId;
    const snapshot = await grants.capture(profileId);
    if (snapshot.epoch !== epoch || context.signal.aborted)
      throw new EffectRefusal("not-authorized");
    const execution = {
      profileId,
      runId: occurrence.runId,
      generation: occurrence.instance.generation,
      configRevision: occurrence.configRevision ?? occurrence.instance.configRevision,
    };
    const selector: PluginConsentTarget["target"]["selector"] = {
      family: "plugin",
      origin: occurrence.instance.package.origin,
      packageId: occurrence.instance.package.id,
      digest: occurrence.instance.package.digest,
      capability: effect.kind === "state.compare-exchange" ? "state.write" : effect.kind,
      namespace: occurrence.instance.stateNamespace,
      targetId:
        effect.kind === "tool.invoke"
          ? effect.toolId
          : "key" in effect
            ? effect.key
            : effect.kind === "presentation.publish"
              ? effect.registrationId
              : effect.kind === "workspace.write"
                ? effect.path
                : effect.kind === "url.open"
                  ? openableUrl(effect.url).origin
                  : effect.kind,
      destinationId: effect.kind === "network.request" ? effect.destinationId : "none",
      revision:
        effect.kind === "tool.invoke"
          ? effect.revision
          : effect.kind === "network.request"
            ? `${effect.destinationRevision}:${effect.method}`
            : effect.kind === "presentation.publish"
              ? effect.expectedRevision
              : occurrence.instance.package.digest,
    };
    let claim =
      occurrence.permissionMode === "declared" &&
      effect.kind !== "tool.invoke" &&
      !consentEffect(effect)
        ? grants.snapshotClaim(profileId, snapshot)
        : effect.kind === "tool.invoke" && effect.everyCall
          ? undefined
          : grants.match(profileId, snapshot, selector);
    if (!claim) {
      const approvalId = randomUUID();
      const binding = createHash("sha256")
        .update(
          JSON.stringify([
            execution,
            context.occurrenceId,
            context.actionId,
            context.actionRevision,
            effect,
          ]),
        )
        .digest("hex");
      const target: PluginConsentTarget = {
        approvalId,
        ...(occurrence.operationId ? { operationId: occurrence.operationId } : {}),
        execution,
        selectors: [selector],
        ...(effect.kind === "tool.invoke" && effect.everyCall
          ? {
              persistentUnavailableReason:
                "This tool asks for approval on every call; no session or saved grant can cover it.",
            }
          : {}),
        ...(effect.kind === "network.request" && networkDestination
          ? {
              networkDestination: networkDestination(
                effect.destinationId,
                effect.destinationRevision,
              ),
            }
          : {}),
        target: {
          approvalId,
          binding,
          execution,
          occurrenceId: context.occurrenceId,
          actionId: context.actionId,
          actionRevision: context.actionRevision,
          operation: describe?.(effect) ?? JSON.stringify(effect),
          selector,
        },
      };
      if (!(await request(target, context))) throw new EffectRefusal("not-authorized");
      claim = await grants.approved(profileId, snapshot, approvalId, execution, binding);
    }
    let fresh = await grants.capture(profileId);
    if (!claim?.current() || context.signal.aborted) throw new EffectRefusal("not-authorized");
    return {
      get epoch() {
        return fresh.epoch;
      },
      current: claim.current,
      revalidate: async () => {
        if (
          occurrence.operationId === null ||
          !(await claim.revalidate(execution, occurrence.operationId))
        )
          return false;
        fresh = await grants.capture(profileId);
        return claim.current() && !context.signal.aborted;
      },
    };
  };
}

export interface CommandOwner {
  readonly identity: {
    readonly runtimeId: string;
    readonly historyId: string;
    readonly sessionId: string;
  };
  readonly profileId: string;
  readonly configRevision: string;
  readonly submissionId: string;
  readonly clientId: string;
  readonly admittedConfig: PluginHostJson;
  readonly permissionCeiling: readonly EffectCapability[];
}
interface BoundHost {
  readonly host: ProcessPluginHost;
  readonly instance: PluginHostInstance;
  eligible(record: ContributionRecord): boolean;
}
export interface CommandDispatch {
  readonly operationId: string;
  readonly invocationId: string;
  readonly status: "admitted";
  /** The package that owns the command, as the host admitted it. */
  readonly package: { readonly origin: string; readonly id: string };
  readonly completed: Promise<PluginInvocationResult>;
}

/** Trusted runtime admission, distinct from registry metadata and client-supplied identity. */
/** Scopes are compared by field, not key order: callbacks rebuild the admitted scope. */
function sameScope(left: PluginHostScope, right: PluginHostScope): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        JSON.stringify(left[key as keyof PluginHostScope]) ===
          JSON.stringify(right[key as keyof PluginHostScope]),
    )
  );
}

export class PluginCommandDispatcher {
  private readonly hosts = new Map<string, BoundHost>();
  private readonly submissions = new Set<string>();
  readonly turns = new PluginTurnBackend();
  readonly nested = new NestedToolBackend();
  readonly children = new PluginChildBackend();
  private readonly admittedCustomizations = new Map<
    string,
    readonly { record: ContributionRecord; binding: BoundHost }[]
  >();
  private readonly retainedSettlements = new Map<
    string,
    {
      controller: AbortController;
      done: Promise<void>;
      cancelQueued?: () => Promise<void>;
      settle(): void;
    }
  >();
  customizationSignal(runId: string): AbortSignal | undefined {
    return this.retainedSettlements.get(runId)?.controller.signal;
  }
  customizationDescriptor(runId: string, reference: ContributionReference) {
    return (
      this.admittedCustomizations.get(runId)?.map(({ record }) => record) ??
      this.registry.discover()
    ).find(
      (record) =>
        record.registrationId === reference.registrationId &&
        record.revision === reference.expectedRevision,
    )?.descriptor;
  }
  retainCustomizationRun(
    runId: string,
    profileId: string,
    references: readonly { registrationId: string; revision: string }[],
    cancelQueued?: () => Promise<void>,
    parentRunId?: string,
    admissionLease?: GenerationLease,
  ): () => void {
    // The admission lease keeps these exact registrations alive across journal/tool preparation.
    const available = admissionLease
      ? this.registry
          .discover()
          .filter((record) =>
            admissionLease.generation.bindings.some(
              ({ instance }) =>
                instance.profileId === profileId &&
                this.registry.ownedBy(record.registrationId, instance.instanceId),
            ),
          )
          .map((record) => ({ ...record, state: "eligible" as const }))
      : this.contributionsForRun(profileId, parentRunId ?? runId);
    const selected = available.filter(
      (record) =>
        ["loop", "provider", "tool", "transforming-hook", "controller"].includes(
          record.descriptor.kind,
        ) &&
        references.some(
          (reference) =>
            reference.registrationId === record.registrationId &&
            reference.revision === record.revision,
        ),
    );
    const retained = selected.map((record) => {
      const binding = [...this.hosts.values()].find(
        (candidate) =>
          candidate.instance.profileId === profileId &&
          this.registry.ownedBy(record.registrationId, candidate.instance.instanceId),
      );
      if (!binding) throw new EffectRefusal("not-authorized");
      return { record: structuredClone(record), binding };
    });
    const leases = [...new Set(retained.map(({ record }) => record.key.generation))].map(
      (generation) => this.generations.acquire(generation, "invocation", runId),
    );
    this.admittedCustomizations.set(runId, retained);
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.retainedSettlements.set(runId, {
      controller: new AbortController(),
      done,
      settle,
      ...(cancelQueued ? { cancelQueued } : {}),
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.admittedCustomizations.delete(runId);
      this.retainedSettlements.delete(runId);
      settle();
      for (const lease of leases) lease.release();
    };
  }
  private readonly loopOperations = new Set<string>();
  private readonly commandOperations = new Set<string>();
  private readonly toolOperations = new Set<string>();
  private readonly loopSettlements = new Map<
    string,
    { done: Promise<void>; settle(): void; cancel(): void }
  >();
  async settleLoops(instanceId: string, cancel: boolean): Promise<void> {
    const loops = [...this.loopSettlements]
      .filter(([id]) => this.operations.get(id)?.instanceId === instanceId)
      .map(([, value]) => value);
    const retained = [...this.admittedCustomizations]
      .filter(([, records]) =>
        records.some(({ binding }) => binding.instance.instanceId === instanceId),
      )
      .flatMap(([runId]) => {
        const settlement = this.retainedSettlements.get(runId);
        return settlement ? [settlement] : [];
      });
    if (cancel) {
      for (const run of retained) run.controller.abort();
      await Promise.all(retained.flatMap((run) => (run.cancelQueued ? [run.cancelQueued()] : [])));
    }
    if (cancel) for (const loop of loops) loop.cancel();
    await Promise.all([
      ...loops.map((loop) => loop.done),
      ...retained.map((run) => run.done),
      ...(cancel ? [this.children.settle(instanceId, true)] : []),
    ]);
    await this.children.settle(instanceId, cancel);
  }
  retainsLoop(instanceId: string): boolean {
    return (
      this.children.retains(instanceId) ||
      [...this.admittedCustomizations.values()].some((records) =>
        records.some(({ binding }) => binding.instance.instanceId === instanceId),
      ) ||
      [...this.loopOperations, ...this.toolOperations, ...this.commandOperations].some(
        (id) => this.operations.get(id)?.instanceId === instanceId,
      )
    );
  }
  retainsPresentation(occurrence: EffectOccurrenceInput): boolean {
    if (!occurrence.operationId || !occurrence.runId || !occurrence.identity) return false;
    const operation = this.operations.get(occurrence.operationId);
    return (
      operation?.instanceId === occurrence.instance.instanceId &&
      operation.scope.runId === occurrence.runId &&
      operation.scope.generation === occurrence.instance.generation &&
      operation.scope.profileId === occurrence.instance.profileId &&
      operation.scope.configRevision ===
        (occurrence.configRevision ?? occurrence.instance.configRevision) &&
      operation.scope.runtimeId === occurrence.identity.runtimeId &&
      operation.scope.historyId === occurrence.identity.historyId &&
      operation.scope.sessionId === occurrence.identity.sessionId
    );
  }
  private toolConsent:
    | {
        grants: GrantEnforcement;
        request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>;
      }
    | undefined;
  bindToolConsent(
    grants: GrantEnforcement,
    request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>,
  ): void {
    this.toolConsent = { grants, request };
  }
  private toolDeadlines: ToolDeadlinePolicy = DEFAULT_TOOL_DEADLINES;
  /** Budgets of later tool calls; a call already running keeps the ones it started with. */
  setToolDeadlines(policy: ToolDeadlinePolicy): void {
    this.toolDeadlines = policy;
  }
  private readonly operations = new Map<
    string,
    {
      owner: CommandOwner;
      scope: PluginHostScope;
      registryLease: string;
      instanceId?: string;
      contributionId?: string;
      effectsAllowed?: () => boolean;
      hook?: true;
      occurrences?: Map<string, number>;
    }
  >();
  private readonly fencedOccurrences = new Map<string, number>();
  private retireOperation(operationId: string): void {
    const operation = this.operations.get(operationId);
    if (!operation) return;
    this.operations.delete(operationId);
    const now = performance.now();
    for (const [id, deadline] of this.fencedOccurrences) {
      if (deadline <= now) this.fencedOccurrences.delete(id);
    }
    for (const [id, deadline] of operation.occurrences ?? []) {
      if (deadline > now) this.fencedOccurrences.set(id, deadline);
    }
  }
  readonly registry: ContributionRegistry;
  readonly generations: PluginGenerationRegistry;
  private readonly settled: () => void;
  constructor(
    registry: ContributionRegistry,
    generations: PluginGenerationRegistry,
    settled: () => void = () => {},
  ) {
    this.registry = registry;
    this.generations = generations;
    this.settled = settled;
  }
  discover(profileId: string) {
    let selected: PluginGeneration;
    try {
      selected = this.generations.current();
    } catch {
      return [];
    }
    // Whether a host is eligible does not depend on the record, and asking costs a profile read: ask once per host.
    const eligible = new Map<BoundHost, boolean>();
    const eligibleHost = (binding: BoundHost, record: ContributionRecord) => {
      let value = eligible.get(binding);
      if (value === undefined) eligible.set(binding, (value = binding.eligible(record)));
      return value;
    };
    return this.registry
      .discover()
      .filter(
        (record) =>
          selected.bindings.some(({ instance }) =>
            this.registry.ownedBy(record.registrationId, instance.instanceId),
          ) &&
          [...this.hosts.values()].some(
            (binding) =>
              binding.instance.profileId === profileId &&
              this.registry.ownedBy(record.registrationId, binding.instance.instanceId) &&
              binding.instance.package.digest === record.package.digest &&
              this.generations.declares(binding.instance, record.descriptor) &&
              eligibleHost(binding, record),
          ),
      )
      .map((record) => ({ ...record, state: "eligible" as const }));
  }
  /** Contribution ids of the tools the active packages offer to this profile. */
  toolNames(profileId: string): readonly string[] {
    return this.discover(profileId).flatMap((record) =>
      record.descriptor.kind === "tool" ? [record.descriptor.contributionId] : [],
    );
  }
  bind(binding: BoundHost): void {
    if (this.hosts.has(binding.instance.instanceId)) throw new Error("plugin host already bound");
    this.hosts.set(binding.instance.instanceId, binding);
  }
  unbind(instanceId: string): void {
    this.hosts.delete(instanceId);
  }
  contributionsForRun(profileId: string, runId: string, graphRevision?: string) {
    const retained = this.admittedCustomizations.get(runId);
    return retained
      ? retained
          .filter(
            ({ record, binding }) =>
              binding.instance.profileId === profileId &&
              this.generations.declares(binding.instance, record.descriptor) &&
              binding.eligible(record),
          )
          .map(({ record }) => record)
      : this.discover(profileId).filter((record) => {
          if (graphRevision === undefined) return true;
          for (const { instance } of this.hosts.values())
            if (
              this.registry.ownedBy(record.registrationId, instance.instanceId) &&
              this.generations.belongsTo(instance, graphRevision)
            )
              return true;
          return false;
        });
  }
  toolRecord(profileId: string, runId: string, reference: ContributionReference) {
    const retained = this.admittedCustomizations
      .get(runId)
      ?.find(
        ({ record, binding }) =>
          binding.instance.profileId === profileId &&
          record.registrationId === reference.registrationId &&
          record.revision === reference.expectedRevision &&
          this.generations.declares(binding.instance, record.descriptor) &&
          binding.eligible(record),
      );
    return (
      retained?.record ??
      this.discover(profileId).find(
        (record) =>
          record.registrationId === reference.registrationId &&
          record.revision === reference.expectedRevision,
      )
    );
  }
  invoke(
    reference: ContributionReference,
    input: PluginHostJson,
    ownerInput: CommandOwner,
    submit?: (
      text: string,
      signal: AbortSignal,
      instance: PluginHostInstance,
      scope: PluginHostScope,
      role: ModelRole | undefined,
    ) => Promise<string>,
    delegate?: (
      request: Delegation,
      signal: AbortSignal,
      instance: PluginHostInstance,
      contributionId: string,
    ) => Promise<ChildDelegationResult>,
  ): CommandDispatch {
    const owner = structuredClone(ownerInput);
    const generation = this.generations.current();
    const record = this.registry
      .discover()
      .find((item) => item.registrationId === reference.registrationId);
    if (!record || record.descriptor.kind !== "command")
      throw new EffectRefusal("undeclared-contribution");
    if (
      record.revision !== reference.expectedRevision ||
      !generation.bindings.some(({ instance }) =>
        this.registry.ownedBy(record.registrationId, instance.instanceId),
      )
    )
      throw new EffectRefusal("revision-conflict");
    const descriptor = record.descriptor;
    const candidates = [...this.hosts.values()].filter(
      (binding) =>
        this.generations.selects(binding.instance, generation) &&
        binding.instance.profileId === owner.profileId &&
        binding.instance.runtimeId === owner.identity.runtimeId &&
        this.registry.ownedBy(record.registrationId, binding.instance.instanceId) &&
        binding.instance.package.digest === record.package.digest &&
        this.generations.declares(binding.instance, descriptor) &&
        binding.eligible(record),
    );
    const binding = candidates.length === 1 ? candidates[0] : undefined;
    if (!binding) throw new EffectRefusal("not-authorized");
    if (
      this.registry
        .discover()
        .some(
          (item) =>
            item.registrationId !== record.registrationId &&
            generation.bindings.some(({ instance }) =>
              this.registry.ownedBy(item.registrationId, instance.instanceId),
            ) &&
            item.descriptor.kind === "command" &&
            item.descriptor.name === descriptor.name &&
            this.discover(owner.profileId).some(
              (visible) => visible.registrationId === item.registrationId,
            ),
        )
    )
      throw new EffectRefusal("undeclared-contribution");
    const submission = JSON.stringify([owner.identity, owner.clientId, owner.submissionId]);
    if (this.submissions.has(submission)) throw new EffectRefusal("occurrence-conflict");
    const contributionOwner = {
      instanceId: binding.instance.instanceId,
      generation: binding.instance.generation,
      package: binding.instance.package,
    };
    const metadata = this.registry.retainMetadata(contributionOwner, reference);
    if (!metadata) throw new EffectRefusal("revision-conflict");
    const operationId = randomUUID();
    const invocationId = randomUUID();
    const lease = this.generations.acquire(binding.instance.generation, "invocation", invocationId);
    const releaseSubmission = submit
      ? this.turns.bindSubmission(operationId, (text, signal, role) =>
          submit(text, signal, binding.instance, scope, role),
        )
      : undefined;
    const delegated = new Set<Promise<ChildDelegationResult>>();
    const releaseDelegate = delegate
      ? this.children.bindCommand(operationId, (request, signal) => {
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
    this.operations.set(operationId, {
      owner,
      scope,
      registryLease: lease.id,
      instanceId: binding.instance.instanceId,
      contributionId: descriptor.contributionId,
    });
    this.submissions.add(submission);
    this.commandOperations.add(operationId);
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    this.loopSettlements.set(operationId, {
      done,
      settle,
      cancel: () => binding.host.cancel(invocationId, scope),
    });
    let completed: Promise<PluginInvocationResult>;
    const release = () => {
      settle();
      this.loopSettlements.delete(operationId);
      this.commandOperations.delete(operationId);
      this.retireOperation(operationId);
      this.settled();
      releaseSubmission?.();
      releaseDelegate?.();
      this.registry.releaseMetadata(contributionOwner, metadata);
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
            return result;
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
  async invokeCustomization(
    reference: ContributionReference,
    input: PluginHostJson,
    owner: CommandOwner,
    runId: string,
    phase: "loop" | "prepare" | "complete" | "result" | "transform" | "settle",
    signal?: AbortSignal,
    turn?: RuntimeTurnService,
    remainingMs?: number,
  ): Promise<PluginInvocationResult> {
    const retainedSignal = this.retainedSettlements.get(runId)?.controller.signal;
    if (retainedSignal)
      signal = signal ? AbortSignal.any([signal, retainedSignal]) : retainedSignal;
    const retained = this.admittedCustomizations
      .get(runId)
      ?.find(
        ({ record }) =>
          record.registrationId === reference.registrationId &&
          record.revision === reference.expectedRevision,
      );
    const record =
      retained?.record ??
      this.registry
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
      [...this.hosts.values()].find(
        (candidate) =>
          candidate.instance.profileId === owner.profileId &&
          candidate.instance.runtimeId === owner.identity.runtimeId &&
          this.registry.ownedBy(record.registrationId, candidate.instance.instanceId) &&
          (candidate.eligible(record) ||
            [...this.loopOperations].some(
              (id) =>
                this.operations.get(id)?.scope.runId === runId &&
                this.operations.get(id)?.instanceId === candidate.instance.instanceId,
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
    const lease = this.generations.acquire(record.key.generation, "invocation", invocationId);
    const scope: PluginHostScope = {
      ...owner.identity,
      profileId: owner.profileId,
      configRevision: owner.configRevision,
      generation: record.key.generation,
      runId,
      operationId,
    };
    this.operations.set(operationId, {
      owner: structuredClone(owner),
      scope,
      registryLease: lease.id,
      instanceId: binding.instance.instanceId,
      contributionId: descriptor.contributionId,
      ...(turn?.effectsAllowed ? { effectsAllowed: turn.effectsAllowed } : {}),
      ...(phase === "transform" || phase === "settle" ? { hook: true as const } : {}),
    });
    const releaseTurn = turn ? this.turns.bind(operationId, turn) : undefined;
    if (phase === "loop") this.loopOperations.add(operationId);
    if (phase === "loop" || phase === "result" || phase === "transform" || phase === "settle") {
      let settle!: () => void;
      const done = new Promise<void>((resolve) => {
        settle = resolve;
      });
      this.loopSettlements.set(operationId, {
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
      this.loopSettlements.get(operationId)?.settle();
      this.loopSettlements.delete(operationId);
      this.loopOperations.delete(operationId);
      this.retireOperation(operationId);
      this.settled();
      lease.release();
    }
  }
  async invokeTool(
    reference: ContributionReference,
    input: PluginHostJson,
    ownerInput: CommandOwner,
    runId: string,
    signal?: AbortSignal,
    /** The model's call id for this call; the tool may then call other tools of the run under it. */
    parentCallId?: string,
  ): Promise<PluginInvocationResult> {
    const owner = structuredClone(ownerInput);
    const record = this.toolRecord(owner.profileId, runId, reference);
    const consent = this.toolConsent;
    if (!record || record.descriptor.kind !== "tool" || !consent)
      throw new EffectRefusal("not-authorized");
    const descriptor = record.descriptor;
    const args = structuredClone(input);
    if (!matchesToolSchema(descriptor.inputSchema, args))
      throw new EffectRefusal("undeclared-contribution");
    const binding = [...this.hosts.values()].find(
      (candidate) =>
        candidate.instance.profileId === owner.profileId &&
        candidate.instance.runtimeId === owner.identity.runtimeId &&
        this.registry.ownedBy(record.registrationId, candidate.instance.instanceId) &&
        candidate.eligible(record),
    );
    if (!binding) throw new EffectRefusal("not-authorized");
    const operationId = randomUUID();
    const invocationId = randomUUID();
    const lease = this.generations.acquire(record.key.generation, "invocation", invocationId);
    const scope: PluginHostScope = {
      ...owner.identity,
      profileId: owner.profileId,
      configRevision: owner.configRevision,
      generation: record.key.generation,
      runId,
      operationId,
    };
    const deadlines = this.toolDeadlines;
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
      if (
        controller.signal.aborted ||
        (!dispatched && !this.toolRecord(owner.profileId, runId, reference))
      )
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
      );
      current();
      if (!claim.current()) throw new EffectRefusal("not-authorized");
      this.operations.set(operationId, {
        owner,
        scope,
        registryLease: lease.id,
        instanceId: binding.instance.instanceId,
        contributionId: descriptor.contributionId,
      });
      this.toolOperations.add(operationId);
      releaseNested = parentCallId
        ? this.nested.bindCall(operationId, parentCallId, signal)
        : undefined;
      let finish!: () => void;
      const done = new Promise<void>((resolve) => {
        finish = resolve;
      });
      this.loopSettlements.set(operationId, { done, settle: finish, cancel: abort });
      dispatched = true;
      const result = await binding.host.invoke(
        invocationId,
        scope,
        descriptor.handler,
        args,
        callMs,
      );
      settled = true;
      current();
      if (!claim.current() && !(await claim.revalidate()))
        throw new EffectRefusal("not-authorized");
      current();
      if (!claim.current()) throw new EffectRefusal("not-authorized");
      if (
        result.status === "completed" &&
        !matchesToolSchema(descriptor.outputSchema, result.output)
      )
        return { status: "failed" };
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
      this.loopSettlements.get(operationId)?.settle();
      this.loopSettlements.delete(operationId);
      this.toolOperations.delete(operationId);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      this.retireOperation(operationId);
      this.settled();
      lease.release();
    }
  }
  async viewAction(presentation: PresentationDelivery, action: PublicParams<"client.view.action">) {
    const { occurrence } = presentation;
    const record = this.registry
      .discover()
      .find((item) => item.registrationId === presentation.registrationId);
    const binding = this.hosts.get(occurrence.instance.instanceId);
    if (
      !record ||
      record.descriptor.kind !== "view" ||
      !record.descriptor.actionHandler ||
      !binding ||
      !binding.eligible(record) ||
      !(this.generations.selects(binding.instance) || this.retainsPresentation(occurrence)) ||
      !this.registry.ownedBy(record.registrationId, binding.instance.instanceId) ||
      !this.generations.declares(binding.instance, record.descriptor) ||
      !occurrence.identity ||
      !occurrence.operationId ||
      !occurrence.runId
    )
      throw new EffectRefusal("not-authorized");
    const scope: PluginHostScope = {
      ...occurrence.identity,
      profileId: occurrence.instance.profileId,
      configRevision: occurrence.configRevision ?? occurrence.instance.configRevision,
      generation: occurrence.instance.generation,
      operationId: occurrence.operationId,
      runId: occurrence.runId,
    };
    const lease = this.generations.acquire(scope.generation, "callback", action.actionId);
    const previous = this.operations.get(scope.operationId);
    if (!previous)
      this.operations.set(scope.operationId, {
        scope,
        registryLease: lease.id,
        owner: {
          identity: occurrence.identity,
          profileId: scope.profileId,
          configRevision: scope.configRevision,
          clientId: action.attachmentId,
          submissionId: action.actionId,
          admittedConfig: occurrence.admittedConfig,
          permissionCeiling: occurrence.permissionCeiling,
        },
      });
    try {
      return await binding.host.viewAction({
        instanceId: binding.instance.instanceId,
        invocationId: randomUUID(),
        scope,
        registrationId: record.registrationId,
        expectedRevision: record.revision,
        handler: record.descriptor.actionHandler,
        remainingMs: 30000,
        viewId: action.scope.viewId,
        viewRevision: action.scope.viewRevision,
        nodeId: action.nodeId,
        value: action.value,
      });
    } finally {
      if (!previous) this.retireOperation(scope.operationId);
      lease.release();
    }
  }
  allowsEffects(occurrence: EffectOccurrenceInput): boolean {
    if (
      occurrence.dispatcherOccurrenceId &&
      this.fencedOccurrences.has(occurrence.dispatcherOccurrenceId)
    )
      return false;
    if (!occurrence.operationId) return true;
    const operation = this.operations.get(occurrence.operationId);
    if (operation) return operation.effectsAllowed?.() !== false;
    // Core observations are not captured for dispatcher-owned operations.
    return true;
  }
  captureOccurrence(
    instance: PluginHostInstance,
    scope: PluginHostScope,
    deadline: number,
    permissions: Pick<EffectOccurrenceInput, "permissionMode" | "requestedCapabilities">,
  ): EffectOccurrenceInput {
    const operation = this.operations.get(scope.operationId);
    if (
      !operation ||
      !sameScope(operation.scope, scope) ||
      instance.profileId !== scope.profileId ||
      instance.generation !== scope.generation
    )
      throw new EffectRefusal("stale-scope");
    const childCapabilities: readonly EffectCapability[] =
      this.loopOperations.has(scope.operationId) || this.toolOperations.has(scope.operationId)
        ? [
            "child.roles",
            "child.status",
            "child.await",
            "child.start",
            "child.cancel",
            "child.worktree",
            "child.handoff",
          ]
        : this.registry
              .discover()
              .some(
                (record) =>
                  record.descriptor.kind === "command" &&
                  record.descriptor.contributionId === operation.contributionId &&
                  this.registry.ownedBy(record.registrationId, instance.instanceId),
              )
          ? ["child.delegate"]
          : [];
    // A request hook may refresh what it published and read or write its own saved state (a turn
    // controller keeps its goal there); every other effect stays refused.
    const permissionCeiling = operation.hook
      ? operation.owner.permissionCeiling.filter((capability) => HOOK_CAPABILITIES.has(capability))
      : [
          ...operation.owner.permissionCeiling.filter(
            (capability) => !capability.startsWith("child."),
          ),
          ...childCapabilities,
        ];
    const dispatcherOccurrenceId = randomUUID();
    operation.occurrences ??= new Map();
    operation.occurrences.set(dispatcherOccurrenceId, deadline);
    return {
      instance,
      dispatcherOccurrenceId,
      configRevision: scope.configRevision,
      identity: operation.owner.identity,
      operationId: scope.operationId,
      runId: scope.runId,
      deadline,
      purpose: "invocation",
      admittedConfig: operation.owner.admittedConfig,
      permissionCeiling,
      ...(operation.hook ? { hook: true as const } : {}),
      registryLease: operation.registryLease,
      ...(operation.contributionId ? { contributionId: operation.contributionId } : {}),
      ...(this.loopOperations.has(scope.operationId)
        ? {
            permissionMode: "inherit-profile" as const,
            requestedCapabilities: [],
            permissionCeiling: [
              ...permissionCeiling,
              "model.request" as const,
              "tool.call" as const,
            ],
          }
        : permissions),
    };
  }
}

const HOOK_CAPABILITIES: ReadonlySet<string> = new Set([
  "presentation.publish",
  "state.read",
  "state.write",
  "tool.catalog",
]);
/** Request hooks run per model request, so their publishes are bounded: this many per window. */
const HOOK_PUBLISH_LIMIT = 20;
/** Live deliveries kept per registration and session: older ones leave the contribution frame. */
const RETAINED_VIEWS = 4;
const RETAINED_NOTIFICATIONS = 16;
const HOOK_PUBLISH_WINDOW_MS = 10_000;

export interface PresentationDelivery {
  readonly deliveryId: string;
  readonly registrationId: string;
  readonly revision: string;
  readonly occurrence: EffectOccurrenceInput;
  readonly delivery: ContributionDelivery;
}
/** Runtime delivery records; attachment-local bindings and rendering belong to the client join. */
export class PluginPresentationBackend implements EffectBackend {
  readonly capMs = 30000;
  private readonly records = new Map<
    string,
    { readonly registrationRevision: string; readonly presentation: PresentationDelivery }
  >();
  private readonly listeners = new Set<() => void>();
  private readonly deliveryListeners = new Set<(delivery: PresentationDelivery) => void>();
  subscribeDelivery(listener: (delivery: PresentationDelivery) => void): () => void {
    this.deliveryListeners.add(listener);
    return () => {
      this.deliveryListeners.delete(listener);
    };
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private readonly registry: ContributionRegistry;
  private readonly mode: ContributionMode;
  private readonly eligible: (
    record: ContributionRecord,
    occurrence: EffectOccurrenceInput,
  ) => boolean;
  /** When each request-hook publish happened, per instance and registration. */
  private readonly hookPublishes = new Map<string, number[]>();
  private readonly now: () => number;
  constructor(
    registry: ContributionRegistry,
    mode: ContributionMode,
    eligible: (record: ContributionRecord, occurrence: EffectOccurrenceInput) => boolean,
    now: () => number = () => performance.now(),
  ) {
    this.registry = registry;
    this.mode = mode;
    this.eligible = eligible;
    this.now = now;
    registry.subscribe(() => this.retire());
  }
  /** Tells readers something about the published views changed that is not a delivery (a refused view). */
  touch(): void {
    for (const listener of this.listeners) queueMicrotask(listener);
  }
  retire(): void {
    if (this.records.size === 0) return;
    const records = this.registry.discover();
    let changed = false;
    for (const [key, { registrationRevision, presentation }] of this.records) {
      const record = records.find(
        (item) =>
          item.registrationId === presentation.registrationId &&
          item.revision === registrationRevision &&
          this.registry.ownedBy(item.registrationId, presentation.occurrence.instance.instanceId) &&
          item.key.generation === presentation.occurrence.instance.generation &&
          item.package.digest === presentation.occurrence.instance.package.digest,
      );
      if (!record || !this.eligible(record, presentation.occurrence)) {
        this.records.delete(key);
        changed = true;
      }
    }
    if (changed) for (const listener of this.listeners) queueMicrotask(listener);
  }
  /** Hooks run on every request: each registration may publish this often, then is refused. */
  private admitHookPublish(registrationId: string, occurrence: EffectOccurrenceInput): void {
    const key = `${occurrence.instance.instanceId}:${registrationId}`;
    const now = this.now();
    const recent = (this.hookPublishes.get(key) ?? []).filter(
      (at) => now - at < HOOK_PUBLISH_WINDOW_MS,
    );
    if (recent.length >= HOOK_PUBLISH_LIMIT) throw new EffectRefusal("limit-exceeded");
    recent.push(now);
    this.hookPublishes.set(key, recent);
    if (this.hookPublishes.size > 128)
      for (const [name, times] of this.hookPublishes)
        if (times.every((at) => now - at >= HOOK_PUBLISH_WINDOW_MS))
          this.hookPublishes.delete(name);
  }
  /**
   * Every command invocation publishes under a new operation, so a long-running package would keep
   * every copy live until a replacement no longer fits one frame and each client has to be
   * repaired. Earlier operations keep their bound actions, but only this many; a notification has
   * no controls and is kept less.
   */
  private trim(
    registrationId: string,
    occurrence: EffectOccurrenceInput,
    delivery: ContributionDelivery,
  ): void {
    const viewId = delivery.kind === "notification" ? undefined : delivery.view.scope.viewId;
    const identity = JSON.stringify(occurrence.identity);
    const same = [...this.records].filter(
      ([, { presentation: p }]) =>
        p.registrationId === registrationId &&
        p.occurrence.instance.instanceId === occurrence.instance.instanceId &&
        JSON.stringify(p.occurrence.identity) === identity &&
        (p.delivery.kind === "notification" ? undefined : p.delivery.view.scope.viewId) === viewId,
    );
    const keep = (viewId === undefined ? RETAINED_NOTIFICATIONS : RETAINED_VIEWS) - 1;
    for (const [key] of same.slice(0, Math.max(0, same.length - keep))) this.records.delete(key);
  }
  /** At the cap a publish replaces the oldest delivery of the same registration instead of failing. */
  private oldestOf(registrationId: string, occurrence: EffectOccurrenceInput) {
    for (const [key, { presentation }] of this.records)
      if (
        presentation.registrationId === registrationId &&
        presentation.occurrence.instance.instanceId === occurrence.instance.instanceId
      )
        return key;
    return undefined;
  }
  private supersedable(registrationId: string, occurrence: EffectOccurrenceInput): boolean {
    return this.oldestOf(registrationId, occurrence) !== undefined;
  }
  private evict(registrationId: string, occurrence: EffectOccurrenceInput): void {
    const oldest = this.oldestOf(registrationId, occurrence);
    if (oldest === undefined) throw new EffectRefusal("limit-exceeded");
    this.records.delete(oldest);
  }
  snapshot(): readonly PresentationDelivery[] {
    this.retire();
    return structuredClone([...this.records.values()].map(({ presentation }) => presentation));
  }
  async prepare(
    effect: Parameters<EffectBackend["prepare"]>[0],
    context: Parameters<EffectBackend["prepare"]>[1],
  ) {
    if (effect.kind !== "presentation.publish") throw new EffectRefusal("unavailable");
    const delivery = captureContributionDelivery(effect.delivery, this.mode);
    if (!delivery) throw new EffectRefusal("not-authorized");
    const occurrence = context.occurrence;
    const key = JSON.stringify([
      occurrence.instance.instanceId,
      effect.registrationId,
      occurrence.operationId,
      occurrence.runId,
      occurrence.identity,
    ]);
    const check = () => {
      this.retire();
      const record = this.registry
        .discover()
        .find(
          (item) =>
            item.registrationId === effect.registrationId &&
            item.key.generation === occurrence.instance.generation &&
            item.package.digest === occurrence.instance.package.digest,
        );
      if (!record || !this.eligible(record, occurrence)) throw new EffectRefusal("not-authorized");
      const previous = this.records.get(key)?.presentation;
      if (effect.expectedRevision !== (previous?.revision ?? record.revision))
        throw new EffectRefusal("revision-conflict");
      const target = delivery.kind === "notification" ? delivery.target : delivery.view.target;
      const execution =
        delivery.kind === "notification" ? delivery.execution : delivery.view.execution;
      if (
        target.identity.runtimeId !== occurrence.instance.runtimeId ||
        !occurrence.identity ||
        target.identity.historyId !== occurrence.identity.historyId ||
        target.identity.sessionId !== occurrence.identity.sessionId ||
        target.operationId !== occurrence.operationId ||
        execution.profileId !== occurrence.instance.profileId ||
        execution.generation !== occurrence.instance.generation ||
        execution.configRevision !==
          (occurrence.configRevision ?? occurrence.instance.configRevision) ||
        execution.runId !== occurrence.runId
      )
        throw new EffectRefusal("stale-scope");
      if (delivery.kind === "notification") {
        if (
          record.descriptor.kind !== "notification" ||
          !Object.entries(record.key).every(
            ([name, value]) => delivery.key[name as keyof typeof delivery.key] === value,
          )
        )
          throw new EffectRefusal("undeclared-contribution");
      } else if (
        record.descriptor.kind !== "view" ||
        delivery.view.scope.pluginId !== record.package.id ||
        delivery.view.scope.pluginGeneration !== record.key.generation ||
        delivery.view.scope.viewId !== record.descriptor.viewId
      )
        throw new EffectRefusal("undeclared-contribution");
      if (
        delivery.kind !== "notification" &&
        delivery.view.rich &&
        (record.descriptor.kind !== "view" ||
          record.descriptor.rich?.kind !== delivery.view.rich.kind)
      )
        throw new EffectRefusal("undeclared-contribution");
      if (
        !previous &&
        this.records.size >= 128 &&
        !this.supersedable(effect.registrationId, occurrence)
      )
        throw new EffectRefusal("limit-exceeded");
      return record;
    };
    check();
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        const record = check();
        if (occurrence.hook) this.admitHookPublish(effect.registrationId, occurrence);
        if (!this.records.has(key)) this.trim(effect.registrationId, occurrence, delivery);
        if (!this.records.has(key) && this.records.size >= 128)
          this.evict(effect.registrationId, occurrence);
        const deliveryId = randomUUID();
        const revision = randomUUID();
        const captured: ContributionDelivery =
          delivery.kind === "notification"
            ? structuredClone(delivery)
            : {
                ...structuredClone(delivery),
                view: {
                  ...structuredClone(delivery.view),
                  scope: { ...delivery.view.scope, viewRevision: revision },
                },
              };
        const presentation: PresentationDelivery = {
          deliveryId,
          registrationId: effect.registrationId,
          revision,
          occurrence: structuredClone(occurrence),
          delivery: captured,
        };
        // Retain inert history before acknowledging delivery or exposing live handles.
        for (const listener of this.deliveryListeners) listener(presentation);
        this.records.set(key, {
          registrationRevision: record.revision,
          presentation,
        });
        for (const listener of this.listeners) queueMicrotask(listener);
        return { deliveryId, revision, status: "accepted" };
      },
      release() {},
    };
  }
}

export async function createPluginEffectLedger(input: {
  readonly stateDirectory: string;
  readonly workspaceDirectory: string;
  readonly authority: EffectAuthority;
  readonly mode: ContributionMode;
  readonly presentation: PluginPresentationBackend;
  readonly destinations: PrivateNetworkDestinations;
  readonly credentials: NetworkCredentialResolver;
  readonly turns?: PluginTurnBackend;
  readonly nested?: NestedToolBackend;
  readonly children?: PluginChildBackend;
  readonly generations?: PluginGenerationRegistry;
  readonly installedTools?: (profileId: string) => readonly string[];
  /** What the application offers packages beyond their own state: jobs, the editor, secrets. */
  readonly host?: {
    readonly services: PluginHostServices;
    readonly jobs: PluginJobRegistry | undefined;
    readonly secrets: SecretLookup;
    /** A package's manifest `maxResponseBytes`, when it declares one. */
    readonly responseBytes?: (origin: string, packageId: string) => number | undefined;
  };
}): Promise<PluginEffectLedger> {
  const scrubbed = (backend: EffectBackend): EffectBackend => {
    const scrubber = input.host?.secrets.scrubber;
    return scrubber
      ? {
          capMs: backend.capMs,
          prepare: (effect, context) => {
            const { package: pkg } = context.occurrence.instance;
            return backend.prepare(scrubber.scrub(pkg.origin, pkg.id, effect), context);
          },
        }
      : backend;
  };
  // Node's HTTP module initializes its web stack; no network backend is needed in core startup.
  const { NetworkRequestBackend } = await import("./backends/network.ts");
  const state = new PrivateEffectState(
    input.stateDirectory,
    input.workspaceDirectory,
    undefined,
    input.generations,
  );
  const ledger = new PluginEffectLedger(
    input.authority,
    {
      "state.read": state,
      "state.compare-exchange": state,
      "desktop.submit": scrubbed(createDesktopBackend()),
      "workspace.open": createOpenBackend(input.workspaceDirectory, input.host?.services ?? {}),
      "url.open": createUrlOpenBackend(input.host?.services ?? {}),
      "workspace.write": createWriteBackend(input.workspaceDirectory),
      ...(input.host?.jobs ? { "job.register": createJobBackend(input.host.jobs) } : {}),
      ...(input.host?.services.secrets
        ? { "secret.read": createSecretBackend(input.host.services.secrets, input.host.secrets) }
        : {}),
      "network.request": new NetworkRequestBackend(
        input.destinations,
        input.credentials,
        undefined,
        input.workspaceDirectory,
        input.host?.responseBytes,
      ),
      "presentation.publish": scrubbed(input.presentation),
      ...(input.turns
        ? {
            "model.request": input.turns,
            "tool.call": input.turns,
            "model.submit": input.turns,
            "original.read": input.turns,
          }
        : {}),
      ...(input.nested ? { "tool.catalog": input.nested, "tool.nested": input.nested } : {}),
      ...(input.children
        ? {
            "child.delegate": input.children,
            "child.roles": input.children,
            "child.start": input.children,
            "child.status": input.children,
            "child.await": input.children,
            "child.cancel": input.children,
            "child.worktree": input.children,
            "child.handoff": input.children,
          }
        : {}),
    },
    () => performance.now(),
    input.mode,
  );
  ledger.installedTools = input.installedTools;
  return ledger;
}
