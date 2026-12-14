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
import type { PluginTurnBackend, RuntimeTurnService } from "./turn-service.ts";
import type { NestedToolBackend } from "./nested-tools.ts";
import type { PluginChildBackend } from "./child-service.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { GenerationLease, PluginGenerationRegistry } from "./generations.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import { DispatchState, servesScope } from "./dispatch-state.ts";
import type { PluginConsentTarget } from "./dispatch-effects.ts";
import type { ToolDeadlinePolicy } from "./tool-deadlines.ts";
import { invokeCommand } from "./dispatch-command.ts";
import { invokeCustomization } from "./dispatch-customization.ts";
import { invokeTool } from "./dispatch-tool.ts";
import { type PresentationDelivery, viewAction } from "./dispatch-presentation.ts";
import type { PublicParams } from "../../../protocol/src/public-session-methods.ts";
import { randomUUID } from "node:crypto";

export interface CommandOwner {
  readonly identity: {
    readonly runtimeId: string;
    readonly historyId: string;
    readonly sessionId: string;
  };
  readonly profileId: string;
  /** The folder the run belongs to; absent is the launch folder. */
  readonly workspaceIdentity?: string;
  readonly configRevision: string;
  readonly submissionId: string;
  readonly clientId: string;
  readonly admittedConfig: PluginHostJson;
  readonly permissionCeiling: readonly EffectCapability[];
}
/** Which host a call addresses: a profile in a folder (absent is the launch folder). */
export interface HostScope {
  readonly profileId: string;
  readonly workspaceIdentity?: string;
}
export interface BoundHost {
  readonly host: ProcessPluginHost;
  readonly instance: PluginHostInstance;
  eligible(record: ContributionRecord): boolean;
  /** Whether the host serves a folder (absent is the launch folder); a host without it serves all. */
  serves?(workspaceIdentity: string | undefined): boolean;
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
  readonly #state: DispatchState;
  readonly registry: ContributionRegistry;
  readonly generations: PluginGenerationRegistry;
  readonly turns: PluginTurnBackend;
  readonly nested: NestedToolBackend;
  readonly children: PluginChildBackend;
  constructor(
    registry: ContributionRegistry,
    generations: PluginGenerationRegistry,
    settled: () => void = () => {},
  ) {
    this.#state = new DispatchState(registry, generations, settled);
    this.registry = registry;
    this.generations = generations;
    ({ turns: this.turns, nested: this.nested, children: this.children } = this.#state);
  }
  customizationSignal(runId: string): AbortSignal | undefined {
    return this.#state.retainedSettlements.get(runId)?.controller.signal;
  }
  customizationDescriptor(runId: string, reference: ContributionReference) {
    return (
      this.#state.admittedCustomizations.get(runId)?.map(({ record }) => record) ??
      this.registry.discover()
    ).find(
      (record) =>
        record.registrationId === reference.registrationId &&
        record.revision === reference.expectedRevision,
    )?.descriptor;
  }
  retainCustomizationRun(
    runId: string,
    scope: HostScope,
    references: readonly { registrationId: string; revision: string }[],
    cancelQueued?: () => Promise<void>,
    parentRunId?: string,
    admissionLease?: GenerationLease,
  ): () => void {
    const state = this.#state;
    // The admission lease keeps these exact registrations alive across journal/tool preparation.
    const available = admissionLease
      ? this.registry
          .discover()
          .filter((record) =>
            admissionLease.generation.bindings.some(
              ({ instance }) =>
                instance.profileId === scope.profileId &&
                this.registry.ownedBy(record.registrationId, instance.instanceId),
            ),
          )
          .map((record) => ({ ...record, state: "eligible" as const }))
      : state.contributionsForRun(scope, parentRunId ?? runId);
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
      const binding = [...state.hosts.values()].find(
        (candidate) =>
          candidate.instance.profileId === scope.profileId &&
          servesScope(candidate, scope) &&
          this.registry.ownedBy(record.registrationId, candidate.instance.instanceId),
      );
      if (!binding) throw new EffectRefusal("not-authorized");
      return { record: structuredClone(record), binding };
    });
    const leases = [...new Set(retained.map(({ record }) => record.key.generation))].map(
      (generation) => this.generations.acquire(generation, "invocation", runId),
    );
    state.admittedCustomizations.set(runId, retained);
    let settle!: () => void;
    const done = new Promise<void>((resolve) => {
      settle = resolve;
    });
    state.retainedSettlements.set(runId, {
      controller: new AbortController(),
      done,
      settle,
      ...(cancelQueued ? { cancelQueued } : {}),
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.admittedCustomizations.delete(runId);
      state.retainedSettlements.delete(runId);
      settle();
      for (const lease of leases) lease.release();
    };
  }
  async settleLoops(instanceId: string, cancel: boolean): Promise<void> {
    const state = this.#state;
    const loops = [...state.loopSettlements]
      .filter(([id]) => state.operations.get(id)?.instanceId === instanceId)
      .map(([, value]) => value);
    const retained = [...state.admittedCustomizations]
      .filter(([, records]) =>
        records.some(({ binding }) => binding.instance.instanceId === instanceId),
      )
      .flatMap(([runId]) => {
        const settlement = state.retainedSettlements.get(runId);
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
    const state = this.#state;
    return (
      this.children.retains(instanceId) ||
      [...state.admittedCustomizations.values()].some((records) =>
        records.some(({ binding }) => binding.instance.instanceId === instanceId),
      ) ||
      [...state.loopOperations, ...state.toolOperations, ...state.commandOperations].some(
        (id) => state.operations.get(id)?.instanceId === instanceId,
      )
    );
  }
  retainsPresentation(occurrence: EffectOccurrenceInput): boolean {
    return this.#state.retainsPresentation(occurrence);
  }
  bindToolConsent(
    grants: GrantEnforcement,
    request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>,
  ): void {
    this.#state.toolConsent = { grants, request };
  }
  /** Budgets of later tool calls; a call already running keeps the ones it started with. */
  setToolDeadlines(policy: ToolDeadlinePolicy): void {
    this.#state.toolDeadlines = policy;
  }
  discover(scope: HostScope) {
    return this.#state.discover(scope);
  }
  /** Contribution ids of the tools the active packages offer to this profile in this folder. */
  toolNames(scope: HostScope): readonly string[] {
    return this.discover(scope).flatMap((record) =>
      record.descriptor.kind === "tool" ? [record.descriptor.contributionId] : [],
    );
  }
  bind(binding: BoundHost): void {
    if (this.#state.hosts.has(binding.instance.instanceId))
      throw new Error("plugin host already bound");
    this.#state.hosts.set(binding.instance.instanceId, binding);
  }
  unbind(instanceId: string): void {
    this.#state.hosts.delete(instanceId);
  }
  contributionsForRun(scope: HostScope, runId: string, graphRevision?: string) {
    return this.#state.contributionsForRun(scope, runId, graphRevision);
  }
  toolRecord(scope: HostScope, runId: string, reference: ContributionReference) {
    return this.#state.toolRecord(scope, runId, reference);
  }
  invoke(
    reference: ContributionReference,
    input: PluginHostJson,
    ownerInput: CommandOwner,
    submit?: Parameters<typeof invokeCommand>[4],
    delegate?: Parameters<typeof invokeCommand>[5],
  ): CommandDispatch {
    return invokeCommand(this.#state, reference, input, ownerInput, submit, delegate);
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
      this.#state,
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
    return invokeTool(this.#state, reference, input, ownerInput, runId, signal, parentCallId);
  }
  viewAction(presentation: PresentationDelivery, action: PublicParams<"client.view.action">) {
    return viewAction(this.#state, presentation, action);
  }
  allowsEffects(occurrence: EffectOccurrenceInput): boolean {
    if (
      occurrence.dispatcherOccurrenceId &&
      this.#state.fencedOccurrences.has(occurrence.dispatcherOccurrenceId)
    )
      return false;
    if (!occurrence.operationId) return true;
    const operation = this.#state.operations.get(occurrence.operationId);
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
    const operation = this.#state.operations.get(scope.operationId);
    if (
      !operation ||
      !sameScope(operation.scope, scope) ||
      instance.profileId !== scope.profileId ||
      instance.generation !== scope.generation
    )
      throw new EffectRefusal("stale-scope");
    const childCapabilities: readonly EffectCapability[] =
      this.#state.loopOperations.has(scope.operationId) ||
      this.#state.toolOperations.has(scope.operationId)
        ? [
            "child.roles",
            "child.status",
            "child.await",
            "child.start",
            "child.cancel",
            "child.worktree",
            "child.handoff",
            "child.message",
            "child.revive",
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
    // controller keeps its goal there) and put a short question to the background model; every other
    // effect stays refused.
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
      ...(this.#state.loopOperations.has(scope.operationId)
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
  "model.background",
]);
