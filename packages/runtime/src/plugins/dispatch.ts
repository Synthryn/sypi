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
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import type { PluginGenerationRegistry } from "./generations.ts";
import type { ProcessPluginHost, PluginInvocationResult } from "./process-host.ts";
import {
  EffectRefusal,
  PluginEffectLedger,
  PrivateEffectState,
  type EffectAuthority,
  type EffectBackend,
  type EffectCapability,
  type EffectOccurrenceInput,
} from "./effects.ts";
import { createDesktopBackend } from "./backends/desktop.ts";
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

/** Selectors describe future authority; the binding also fixes the exact single-use effect. */
export function pluginConsentPreparation(
  grants: GrantEnforcement,
  request: (
    target: PluginConsentTarget,
    context: Parameters<NonNullable<EffectAuthority["prepare"]>>[1],
  ) => Promise<boolean>,
  networkDestination?: (id: string, revision: string) => string,
): NonNullable<EffectAuthority["prepare"]> {
  return async (effect, context, epoch) => {
    const { occurrence } = context;
    const profileId = occurrence.instance.profileId;
    const snapshot = await grants.capture(profileId);
    if (snapshot.epoch !== epoch || context.signal.aborted)
      throw new EffectRefusal("not-authorized");
    if (occurrence.permissionMode === "declared")
      return { epoch, current: () => grants.current(profileId, snapshot) };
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
        "key" in effect
          ? effect.key
          : effect.kind === "presentation.publish"
            ? effect.registrationId
            : effect.kind,
      destinationId: effect.kind === "network.request" ? effect.destinationId : "none",
      revision:
        effect.kind === "network.request"
          ? `${effect.destinationRevision}:${effect.method}`
          : effect.kind === "presentation.publish"
            ? effect.expectedRevision
            : occurrence.instance.package.digest,
    };
    let claim = grants.match(profileId, snapshot, selector);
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
        execution,
        selectors: [selector],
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
          operation: JSON.stringify(effect),
          selector,
        },
      };
      if (!(await request(target, context))) throw new EffectRefusal("not-authorized");
      claim = await grants.approved(profileId, snapshot, approvalId, execution, binding);
    }
    const fresh = await grants.capture(profileId);
    if (!claim?.current() || context.signal.aborted) throw new EffectRefusal("not-authorized");
    return { epoch: fresh.epoch, current: claim.current };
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
  readonly completed: Promise<PluginInvocationResult>;
}

/** Trusted runtime admission, distinct from registry metadata and client-supplied identity. */
export class PluginCommandDispatcher {
  private readonly hosts = new Map<string, BoundHost>();
  private readonly submissions = new Set<string>();
  private readonly operations = new Map<
    string,
    { owner: CommandOwner; scope: PluginHostScope; registryLease: string }
  >();
  readonly registry: ContributionRegistry;
  readonly generations: PluginGenerationRegistry;
  constructor(registry: ContributionRegistry, generations: PluginGenerationRegistry) {
    this.registry = registry;
    this.generations = generations;
  }
  discover(profileId: string) {
    let generation: string;
    try {
      generation = this.generations.current().graph.revision;
    } catch {
      return [];
    }
    return this.registry
      .discover()
      .filter(
        (record) =>
          record.key.generation === generation &&
          [...this.hosts.values()].some(
            (binding) =>
              binding.instance.profileId === profileId &&
              this.registry.ownedBy(record.registrationId, binding.instance.instanceId) &&
              binding.instance.package.digest === record.package.digest &&
              this.generations.declares(binding.instance, record.descriptor) &&
              binding.eligible(record),
          ),
      )
      .map((record) => ({ ...record, state: "eligible" as const }));
  }
  bind(binding: BoundHost): void {
    if (this.hosts.has(binding.instance.instanceId)) throw new Error("plugin host already bound");
    this.hosts.set(binding.instance.instanceId, binding);
  }
  invoke(
    reference: ContributionReference,
    input: PluginHostJson,
    ownerInput: CommandOwner,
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
      record.key.generation !== generation.graph.revision
    )
      throw new EffectRefusal("revision-conflict");
    const descriptor = record.descriptor;
    const candidates = [...this.hosts.values()].filter(
      (binding) =>
        binding.instance.generation === generation.graph.revision &&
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
            item.key.generation === generation.graph.revision &&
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
    const lease = this.generations.acquire(generation.graph.revision, "invocation", operationId);
    const scope: PluginHostScope = {
      ...owner.identity,
      profileId: owner.profileId,
      configRevision: owner.configRevision,
      generation: generation.graph.revision,
      runId: randomUUID(),
      operationId,
    };
    this.operations.set(operationId, { owner, scope, registryLease: lease.id });
    this.submissions.add(submission);
    let completed: Promise<PluginInvocationResult>;
    const release = () => {
      this.operations.delete(operationId);
      this.registry.releaseMetadata(contributionOwner, metadata);
      lease.release();
    };
    try {
      completed = binding.host
        .invoke(invocationId, scope, descriptor.handler, {
          commandId: descriptor.contributionId,
          arguments: input,
        })
        .finally(release);
    } catch (error) {
      release();
      throw error;
    }
    return { status: "admitted", operationId, invocationId, completed };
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
      record.key.generation !== this.generations.current().graph.revision ||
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
      if (!previous) this.operations.delete(scope.operationId);
      lease.release();
    }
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
      JSON.stringify(operation.scope) !== JSON.stringify(scope) ||
      instance.profileId !== scope.profileId ||
      instance.generation !== scope.generation
    )
      throw new EffectRefusal("stale-scope");
    return {
      instance,
      configRevision: scope.configRevision,
      identity: operation.owner.identity,
      operationId: scope.operationId,
      runId: scope.runId,
      deadline,
      purpose: "invocation",
      admittedConfig: operation.owner.admittedConfig,
      permissionCeiling: operation.owner.permissionCeiling,
      registryLease: operation.registryLease,
      ...permissions,
    };
  }
}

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
  private readonly records = new Map<string, PresentationDelivery>();
  private readonly listeners = new Set<() => void>();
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
  constructor(
    registry: ContributionRegistry,
    mode: ContributionMode,
    eligible: (record: ContributionRecord, occurrence: EffectOccurrenceInput) => boolean,
  ) {
    this.registry = registry;
    this.mode = mode;
    this.eligible = eligible;
  }
  snapshot(): readonly PresentationDelivery[] {
    return structuredClone([...this.records.values()]);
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
    ]);
    const check = () => {
      const record = this.registry
        .discover()
        .find(
          (item) =>
            item.registrationId === effect.registrationId &&
            item.key.generation === occurrence.instance.generation &&
            item.package.digest === occurrence.instance.package.digest,
        );
      if (!record || !this.eligible(record, occurrence)) throw new EffectRefusal("not-authorized");
      const previous = this.records.get(key);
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
      if (!previous && this.records.size >= 128) throw new EffectRefusal("limit-exceeded");
    };
    check();
    return {
      dispatch: async (): Promise<PluginHostJson> => {
        check();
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
        this.records.set(key, {
          deliveryId,
          registrationId: effect.registrationId,
          revision,
          occurrence: structuredClone(occurrence),
          delivery: captured,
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
}): Promise<PluginEffectLedger> {
  // Node's HTTP module initializes its web stack; no network backend is needed in core startup.
  const { NetworkRequestBackend } = await import("./backends/network.ts");
  const state = new PrivateEffectState(input.stateDirectory, input.workspaceDirectory);
  return new PluginEffectLedger(
    input.authority,
    {
      "state.read": state,
      "state.compare-exchange": state,
      "desktop.submit": createDesktopBackend(),
      "network.request": new NetworkRequestBackend(input.destinations, input.credentials),
      "presentation.publish": input.presentation,
    },
    () => performance.now(),
    input.mode,
  );
}
