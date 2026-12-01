import { type EffectOccurrenceInput, type EffectBackend, EffectRefusal } from "./effects.ts";
import {
  type ContributionDelivery,
  captureContributionDelivery,
} from "../../../protocol/src/plugin-contribution-snapshot.ts";
import type { ContributionRegistry, ContributionRecord } from "./contribution-registry.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import { performance } from "node:perf_hooks";
import type {
  PluginHostJson,
  PluginHostScope,
} from "../../../protocol/src/plugin-host-contract.ts";
import { randomUUID } from "node:crypto";
import type { DispatchState } from "./dispatch-state.ts";
import type { PublicParams } from "../../../protocol/src/public-session-methods.ts";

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
    {
      readonly registrationRevision: string;
      readonly presentation: PresentationDelivery;
    }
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

/** Delivers a view action to the package that published the view. */
export async function viewAction(
  d: DispatchState,
  presentation: PresentationDelivery,
  action: PublicParams<"client.view.action">,
) {
  const { occurrence } = presentation;
  const record = d.registry
    .discover()
    .find((item) => item.registrationId === presentation.registrationId);
  const binding = d.hosts.get(occurrence.instance.instanceId);
  if (
    !record ||
    record.descriptor.kind !== "view" ||
    !record.descriptor.actionHandler ||
    !binding ||
    !binding.eligible(record) ||
    !(d.generations.selects(binding.instance) || d.retainsPresentation(occurrence)) ||
    !d.registry.ownedBy(record.registrationId, binding.instance.instanceId) ||
    !d.generations.declares(binding.instance, record.descriptor) ||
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
  const lease = d.generations.acquire(scope.generation, "callback", action.actionId);
  const previous = d.operations.get(scope.operationId);
  if (!previous)
    d.operations.set(scope.operationId, {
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
    if (!previous) d.retireOperation(scope.operationId);
    lease.release();
  }
}
