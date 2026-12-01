import type {
  PluginHostJson,
  PluginHostInstance,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  type EffectCapability,
  EffectRefusal,
  type EffectOccurrenceInput,
  type EffectBackendContext,
} from "./effects.ts";
import type { ProcessPluginHost, PluginInvocationResult } from "./process-host.ts";
import type { ContributionRecord, ContributionRegistry } from "./contribution-registry.ts";
import { PluginTurnBackend, type RuntimeTurnService } from "./turn-service.ts";
import { NestedToolBackend } from "./nested-tools.ts";
import { PluginChildBackend } from "./child-service.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { GenerationLease, PluginGenerationRegistry, PluginGeneration } from "./generations.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type { PluginConsentTarget } from "./dispatch-effects.ts";
import { type ToolDeadlinePolicy, DEFAULT_TOOL_DEADLINES } from "./tool-deadlines.ts";
import { performance } from "node:perf_hooks";
import { invokeCommand } from "./dispatch-command.ts";
import { invokeCustomization } from "./dispatch-customization.ts";
import { invokeTool } from "./dispatch-tool.ts";
import { type PresentationDelivery, viewAction } from "./dispatch-presentation.ts";
import type { PublicParams } from "../../../protocol/src/public-session-contract.ts";
import { randomUUID } from "node:crypto";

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
export interface BoundHost {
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
  readonly hosts = new Map<string, BoundHost>();
  readonly submissions = new Set<string>();
  readonly turns = new PluginTurnBackend();
  readonly nested = new NestedToolBackend();
  readonly children = new PluginChildBackend();
  readonly admittedCustomizations = new Map<
    string,
    readonly { record: ContributionRecord; binding: BoundHost }[]
  >();
  readonly retainedSettlements = new Map<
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
  readonly loopOperations = new Set<string>();
  readonly commandOperations = new Set<string>();
  readonly toolOperations = new Set<string>();
  readonly loopSettlements = new Map<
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
  toolConsent:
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
  toolDeadlines: ToolDeadlinePolicy = DEFAULT_TOOL_DEADLINES;
  /** Budgets of later tool calls; a call already running keeps the ones it started with. */
  setToolDeadlines(policy: ToolDeadlinePolicy): void {
    this.toolDeadlines = policy;
  }
  readonly operations = new Map<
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
  readonly fencedOccurrences = new Map<string, number>();
  retireOperation(operationId: string): void {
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
  readonly settled: () => void;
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
    submit?: Parameters<typeof invokeCommand>[4],
    delegate?: Parameters<typeof invokeCommand>[5],
  ): CommandDispatch {
    return invokeCommand(this, reference, input, ownerInput, submit, delegate);
  }
  invokeCustomization(
    reference: ContributionReference,
    input: PluginHostJson,
    owner: CommandOwner,
    runId: string,
    phase: Parameters<typeof invokeCustomization>[5],
    signal?: AbortSignal,
    turn?: RuntimeTurnService,
    remainingMs?: number,
  ): Promise<PluginInvocationResult> {
    return invokeCustomization(
      this,
      reference,
      input,
      owner,
      runId,
      phase,
      signal,
      turn,
      remainingMs,
    );
  }
  invokeTool(
    reference: ContributionReference,
    input: PluginHostJson,
    ownerInput: CommandOwner,
    runId: string,
    signal?: AbortSignal,
    parentCallId?: string,
  ): Promise<PluginInvocationResult> {
    return invokeTool(this, reference, input, ownerInput, runId, signal, parentCallId);
  }
  viewAction(presentation: PresentationDelivery, action: PublicParams<"client.view.action">) {
    return viewAction(this, presentation, action);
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
