import type { PluginHostScope } from "../../../protocol/src/plugin-host-contract.ts";
import type { EffectBackendContext, EffectOccurrenceInput } from "./effects.ts";
import type { ContributionRecord, ContributionRegistry } from "./contribution-registry.ts";
import type { ContributionReference } from "../../../protocol/src/plugin-contribution-contract.ts";
import type { PluginGenerationRegistry, PluginGeneration } from "./generations.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type { PluginConsentTarget } from "./dispatch-effects.ts";
import { type ToolDeadlinePolicy, DEFAULT_TOOL_DEADLINES } from "./tool-deadlines.ts";
import { PluginTurnBackend } from "./turn-service.ts";
import { NestedToolBackend } from "./nested-tools.ts";
import { PluginChildBackend } from "./child-service.ts";
import { performance } from "node:perf_hooks";
import type { BoundHost, CommandOwner, HostScope } from "./dispatch.ts";

export const servesScope = (binding: BoundHost, scope: { workspaceIdentity?: string }) =>
  binding.serves?.(scope.workspaceIdentity) ?? true;

/**
 * The dispatcher's mutable bookkeeping. The dispatcher alone holds it; the extracted invoke
 * functions receive it so they can admit and settle work without reaching into the dispatcher.
 */
export class DispatchState {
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
  readonly loopOperations = new Set<string>();
  readonly commandOperations = new Set<string>();
  readonly toolOperations = new Set<string>();
  readonly loopSettlements = new Map<
    string,
    { done: Promise<void>; settle(): void; cancel(): void }
  >();
  toolConsent:
    | {
        grants: GrantEnforcement;
        request: (target: PluginConsentTarget, context: EffectBackendContext) => Promise<boolean>;
      }
    | undefined;
  toolDeadlines: ToolDeadlinePolicy = DEFAULT_TOOL_DEADLINES;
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

  readonly registry: ContributionRegistry;
  readonly generations: PluginGenerationRegistry;
  readonly settled: () => void;

  constructor(
    registry: ContributionRegistry,
    generations: PluginGenerationRegistry,
    settled: () => void,
  ) {
    this.registry = registry;
    this.generations = generations;
    this.settled = settled;
  }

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

  discover(scope: HostScope) {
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
              binding.instance.profileId === scope.profileId &&
              servesScope(binding, scope) &&
              this.registry.ownedBy(record.registrationId, binding.instance.instanceId) &&
              binding.instance.package.digest === record.package.digest &&
              this.generations.declares(binding.instance, record.descriptor) &&
              eligibleHost(binding, record),
          ),
      )
      .map((record) => ({ ...record, state: "eligible" as const }));
  }

  contributionsForRun(scope: HostScope, runId: string, graphRevision?: string) {
    const retained = this.admittedCustomizations.get(runId);
    return retained
      ? retained
          .filter(
            ({ record, binding }) =>
              binding.instance.profileId === scope.profileId &&
              servesScope(binding, scope) &&
              this.generations.declares(binding.instance, record.descriptor) &&
              binding.eligible(record),
          )
          .map(({ record }) => record)
      : this.discover(scope).filter((record) => {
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

  toolRecord(scope: HostScope, runId: string, reference: ContributionReference) {
    const retained = this.admittedCustomizations
      .get(runId)
      ?.find(
        ({ record, binding }) =>
          binding.instance.profileId === scope.profileId &&
          servesScope(binding, scope) &&
          record.registrationId === reference.registrationId &&
          record.revision === reference.expectedRevision &&
          this.generations.declares(binding.instance, record.descriptor) &&
          binding.eligible(record),
      );
    return (
      retained?.record ??
      this.discover(scope).find(
        (record) =>
          record.registrationId === reference.registrationId &&
          record.revision === reference.expectedRevision,
      )
    );
  }
}
