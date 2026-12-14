import { randomUUID } from "node:crypto";
import {
  isPluginObserverInput,
  type PluginObserverInput,
  type PluginObservationOrigin,
} from "../../../protocol/src/plugin-hooks-contract.ts";
import type {
  PluginHostInstance,
  PluginHostMethodMap,
  PluginHostJson,
  PluginHostNotification,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { ContributionRecord } from "./contribution-registry.ts";
import { EffectRefusal } from "./effects.ts";
import { capturedPluginExecutionOrder, pluginExecutionRank } from "../profiles/plugin-order.ts";

type Closed = Extract<PluginHostNotification, { method: "host.events.closed" }>["params"]["reason"];
export interface CommittedPluginEvent {
  readonly event: PluginObserverInput;
  readonly origin: PluginObservationOrigin;
  readonly admittedConfig?: PluginHostJson;
  /** The folder the event came from; absent is the launch folder. */
  readonly workspaceIdentity?: string;
}
export interface ObserverConnection {
  readonly instance: PluginHostInstance;
  readonly queueEvents: number;
  eligible(record: ContributionRecord): boolean;
  belongsTo(graphRevision: string): boolean;
  prepared?(): boolean;
  associated(historyId: string, sessionId: string): boolean;
  retain?(event: CommittedPluginEvent): () => void;
  observe(
    params: Omit<PluginHostMethodMap["plugin.observe"]["params"], "occurrenceId">,
    admittedConfig?: PluginHostJson,
  ): Promise<PluginHostMethodMap["plugin.observe"]["result"]>;
  cancel(observationId: string, reason: Closed): void;
  fence(subscriptionId: string): void;
  closed(params: Extract<PluginHostNotification, { method: "host.events.closed" }>["params"]): void;
  /** Starts a parked worker; rejects when it cannot be woken. Absent when the host never sleeps. */
  wake?(): Promise<void>;
  /** The worker is stopping for idleness; what it subscribes to now is kept for the next worker. */
  readonly parking?: boolean;
  reserve(id: string, bytes: number): void;
  release(id: string): void;
}
interface Subscription {
  readonly id: string;
  readonly streamId: string;
  connection: ObserverConnection;
  readonly record: ContributionRecord;
  readonly queue: {
    value: CommittedPluginEvent;
    allocation: string;
    bytes: number;
    release?: () => void;
  }[];
  sequence: bigint;
  active?: string;
  closed: boolean;
  /**
   * The worker is stopped for idleness. The subscription and its queue are kept, unreserved in
   * the ledger (a parked instance has no reservation), until the woken worker subscribes again.
   */
  parked: boolean;
  waking: boolean;
}

/** Publish only committed transitions, after the owner releases its transition lock. No replay. */
export class PluginEventPublisher {
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly withdrawn = new Set<string>();
  withdrawConnection(instanceId: string): void {
    this.withdrawn.add(instanceId);
  }
  private readonly settlementWaiters = new Map<string, Set<() => void>>();
  async settleConnection(instanceId: string): Promise<void> {
    if (
      ![...this.subscriptions.values()].some(
        (subscription) =>
          subscription.connection.instance.instanceId === instanceId &&
          (subscription.active || subscription.queue.length),
      )
    )
      return;
    const waiters = this.settlementWaiters.get(instanceId) ?? new Set<() => void>();
    this.settlementWaiters.set(instanceId, waiters);
    // ES2022 does not expose Promise.withResolvers.
    await new Promise<void>((resolve) => waiters.add(resolve));
  }
  private readonly idleWaiters = new Set<() => void>();
  private busy(): boolean {
    return [...this.subscriptions.values()].some((entry) => entry.active || entry.queue.length);
  }
  private wake(): void {
    if (this.busy()) return;
    for (const resolve of this.idleWaiters) resolve();
  }
  /**
   * Resolves true once every committed event has reached its observers, false when `ms` or the
   * signal ran out first. A turn waits here before asking plugins whether it may end, so a
   * controller sees what the observers counted.
   */
  idle(ms: number, signal?: AbortSignal): Promise<boolean> {
    if (!this.busy()) return Promise.resolve(true);
    // ES2022 does not expose Promise.withResolvers.
    let resolve!: (value: boolean) => void;
    const promise = new Promise<boolean>((accept) => {
      resolve = accept;
    });
    const finish = (value: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", giveUp);
      this.idleWaiters.delete(ready);
      resolve(value);
    };
    const ready = () => finish(true);
    const giveUp = () => finish(false);
    const timer = setTimeout(giveUp, ms);
    signal?.addEventListener("abort", giveUp, { once: true });
    this.idleWaiters.add(ready);
    return promise;
  }
  private readonly activated = new Map<
    string,
    { instance: PluginHostInstance; config: PluginHostJson }
  >();
  private readonly serving = new Map<string, (workspaceIdentity: string | undefined) => boolean>();
  private readonly transitions = new Set<(value: CommittedPluginEvent) => void>();
  private draining = false;
  get hasConsumers(): boolean {
    return this.subscriptions.size > 0 || this.transitions.size > 0;
  }
  /** Whether any observer asked for committed message text; without one, no event carries any. */
  wantsCommittedText(): boolean {
    return [...this.subscriptions.values()].some(
      ({ record: { descriptor } }) =>
        descriptor.kind === "observer" && descriptor.includeText === true,
    );
  }
  /** Limits an instance's events to the folders its host serves; unlimited until told. */
  serve(instanceId: string, serves: (workspaceIdentity: string | undefined) => boolean): void {
    this.serving.set(instanceId, serves);
  }
  listen(listener: (value: CommittedPluginEvent) => void): () => void {
    this.transitions.add(listener);
    return () => this.transitions.delete(listener);
  }
  lifecycle(
    instance: PluginHostInstance,
    transition: "activated" | "deactivated",
    admittedConfig?: PluginHostJson,
  ): void {
    const key = JSON.stringify([instance.runtimeId, instance.instanceId, instance.generation]);
    const owner =
      transition === "activated" && admittedConfig !== undefined
        ? structuredClone({ instance, config: admittedConfig })
        : this.activated.get(key);
    if (!owner || (transition === "activated" && this.activated.has(key))) return;
    const captured = owner.instance;
    if (transition === "activated") this.activated.set(key, owner);
    else {
      this.activated.delete(key);
      this.serving.delete(instance.instanceId);
    }
    this.publish({
      admittedConfig: owner.config,
      origin: {
        profileId: captured.profileId,
        configRevision: captured.configRevision,
        submissionId: null,
      },
      event: {
        phase: transition === "activated" ? "plugin.activated" : "plugin.deactivated",
        eventId: randomUUID(),
        revision: randomUUID(),
        outcome: "completed",
        relatedId: captured.instanceId,
        context: {
          kind: "configuration",
          runtimeId: captured.runtimeId,
          profileId: captured.profileId,
          configRevision: captured.configRevision,
        },
        subject: {
          kind: "plugin",
          instanceId: captured.instanceId,
          package: captured.package,
          generation: captured.generation,
          transition,
        },
      },
    });
  }
  subscribe(connection: ObserverConnection, record: ContributionRecord) {
    if (!connection.eligible(record)) throw new EffectRefusal("not-authorized");
    if (record.descriptor.kind !== "observer" && record.descriptor.kind !== "session-event")
      throw new EffectRefusal("undeclared-contribution");
    if (this.subscriptions.size >= 128) throw new EffectRefusal("limit-exceeded");
    const kept = [...this.subscriptions.values()].find(
      (entry) =>
        entry.parked &&
        entry.connection.instance.instanceId === connection.instance.instanceId &&
        JSON.stringify(entry.record.key) === JSON.stringify(record.key),
    );
    if (kept) return connection.parking ? this.receipt(kept) : this.rebind(kept, connection);
    const id = randomUUID();
    // A startup subscription can reach a host that has begun to park; it is kept like the others.
    const parked = connection.parking === true;
    if (!parked) connection.reserve(id, 256);
    const subscription: Subscription = {
      id,
      streamId: randomUUID(),
      connection,
      record,
      queue: [],
      sequence: 0n,
      closed: false,
      parked,
      waking: false,
    };
    this.subscriptions.set(id, subscription);
    return this.receipt(subscription);
  }
  private receipt(subscription: Subscription) {
    return {
      instanceId: subscription.connection.instance.instanceId,
      subscriptionId: subscription.id,
      streamId: subscription.streamId,
      sequence: "0" as const,
    };
  }
  /** The woken worker subscribed again: it takes over the kept stream and its queued events. */
  private rebind(kept: Subscription, connection: ObserverConnection) {
    kept.connection = connection;
    kept.parked = false;
    // The new worker counts from the start of the stream it has just been given.
    kept.sequence = 0n;
    try {
      connection.reserve(kept.id, 256);
      for (const pending of kept.queue) connection.reserve(pending.allocation, pending.bytes);
    } catch {
      this.close(kept, "overflow");
      throw new EffectRefusal("limit-exceeded");
    }
    queueMicrotask(() => {
      void this.drain();
    });
    return this.receipt(kept);
  }
  unsubscribe(instanceId: string, subscriptionId: string) {
    const subscription = this.subscriptions.get(subscriptionId);
    if (subscription && subscription.connection.instance.instanceId !== instanceId)
      throw new EffectRefusal("not-authorized");
    if (subscription) this.close(subscription, "disposed", false);
    return {
      instanceId,
      subscriptionId,
      status: subscription ? ("unsubscribed" as const) : ("already-terminal" as const),
    };
  }
  commit(value: CommittedPluginEvent): void {
    for (const listener of this.transitions) listener(value);
    if (value.event.phase === "approval.resolved") {
      for (const subscription of this.subscriptions.values()) {
        for (let index = subscription.queue.length - 1; index >= 0; index--) {
          const pending = subscription.queue[index];
          if (!pending) continue;
          if (
            (pending.value.event.phase === "approval.waiting" ||
              pending.value.event.phase === "run.blocked") &&
            pending.value.event.relatedId === value.event.relatedId &&
            JSON.stringify(pending.value.event.context) === JSON.stringify(value.event.context)
          ) {
            subscription.queue.splice(index, 1);
            this.unreserve(subscription, pending.allocation);
            pending.release?.();
          }
        }
      }
    }
  }
  publish(input: CommittedPluginEvent): void {
    if (!isPluginObserverInput(input.event))
      throw new TypeError("invalid committed observer event");
    if (this.subscriptions.size === 0) {
      this.commit(input);
      return;
    }
    const value = structuredClone(input);
    this.commit(value);
    for (const subscription of this.subscriptions.values()) {
      const { connection, record } = subscription;
      if (this.withdrawn.has(connection.instance.instanceId)) continue;
      if (connection.prepared?.()) continue;
      if (!connection.eligible(record)) {
        this.close(subscription, "disabled");
        continue;
      }
      if (
        !("phase" in record.descriptor) ||
        record.descriptor.phase !== value.event.phase ||
        !this.scoped(subscription, value)
      )
        continue;
      if (subscription.queue.length >= connection.queueEvents) {
        this.close(subscription, "overflow");
        continue;
      }
      const allocation = randomUUID();
      const bytes = Buffer.byteLength(JSON.stringify(value));
      try {
        if (!subscription.parked) connection.reserve(allocation, bytes);
      } catch {
        this.close(subscription, "overflow");
        continue;
      }
      try {
        const release = connection.retain?.(value);
        subscription.queue.push({ value, allocation, bytes, ...(release ? { release } : {}) });
      } catch {
        this.unreserve(subscription, allocation);
        this.close(subscription, "disabled");
        continue;
      }
      // Dispatch after commit; one drain preserves captured order across asynchronous observers.
      if (subscription.parked) this.wakeParked(subscription);
      else
        queueMicrotask(() => {
          void this.drain();
        });
    }
  }
  /** Events for a stopped worker start its wake at once; if it cannot wake, they are dropped. */
  private wakeParked(subscription: Subscription): void {
    const { connection } = subscription;
    if (subscription.waking || !connection.wake) return;
    subscription.waking = true;
    void connection
      .wake()
      .catch(() => {
        for (const entry of this.subscriptions.values())
          if (
            entry.parked &&
            entry.connection.instance.instanceId === connection.instance.instanceId
          )
            this.close(entry, "disposed");
      })
      .finally(() => {
        subscription.waking = false;
      });
  }
  /** The worker stopped for idleness: keep its subscriptions, and close any it never renewed. */
  parkConnection(instanceId: string): void {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.connection.instance.instanceId !== instanceId) continue;
      if (subscription.parked) {
        this.close(subscription, "disposed");
        continue;
      }
      for (const pending of subscription.queue) subscription.connection.release(pending.allocation);
      subscription.connection.release(subscription.id);
      subscription.parked = true;
      if (subscription.queue.length) this.wakeParked(subscription);
    }
  }
  private unreserve(subscription: Subscription, id: string): void {
    if (!subscription.parked) subscription.connection.release(id);
  }
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const next = [...this.subscriptions.values()].find(
          (entry) => entry.queue.length && !entry.parked,
        )?.queue[0];
        if (!next) break;
        const order = capturedPluginExecutionOrder(next.value.admittedConfig);
        const subscriptions = [...this.subscriptions.values()]
          .filter(
            (entry) =>
              !entry.parked && entry.queue[0]?.value.event.eventId === next.value.event.eventId,
          )
          .toSorted(
            (a, b) =>
              pluginExecutionRank(order, a.record.key.origin, a.record.key.packageId) -
                pluginExecutionRank(order, b.record.key.origin, b.record.key.packageId) ||
              JSON.stringify(a.record.key).localeCompare(JSON.stringify(b.record.key)),
          );
        for (const subscription of subscriptions) await this.deliver(subscription);
      }
    } finally {
      this.draining = false;
      this.wake();
    }
  }
  private scoped(subscription: Subscription, value: CommittedPluginEvent): boolean {
    const { instance } = subscription.connection;
    if (value.origin.profileId !== instance.profileId) return false;
    if (!(this.serving.get(instance.instanceId)?.(value.workspaceIdentity) ?? true)) return false;
    const context = value.event.context;
    if (context.kind === "operation") {
      const scope = context.scope;
      return (
        scope.runtimeId === instance.runtimeId &&
        scope.profileId === instance.profileId &&
        subscription.connection.belongsTo(scope.generation) &&
        scope.configRevision === value.origin.configRevision &&
        subscription.connection.associated(scope.historyId, scope.sessionId)
      );
    }
    if (context.runtimeId !== instance.runtimeId) return false;
    if (context.kind === "session")
      return subscription.connection.associated(context.historyId, context.sessionId);
    return (
      context.profileId === instance.profileId &&
      context.configRevision === value.origin.configRevision
    );
  }
  private async deliver(subscription: Subscription): Promise<void> {
    if (subscription.closed || subscription.active || subscription.parked) return;
    const next = subscription.queue.shift();
    if (!next) return;
    const { connection, record } = subscription;
    if (!connection.eligible(record)) {
      connection.release(next.allocation);
      next.release?.();
      this.close(subscription, "disabled");
      return;
    }
    const descriptor = record.descriptor;
    if (descriptor.kind !== "observer" && descriptor.kind !== "session-event") return;
    const observationId = randomUUID();
    // The committed text goes only to an observer that declared it wants it.
    const { message, ...plain } = next.value.event;
    const event =
      message === undefined || ("includeText" in descriptor && descriptor.includeText)
        ? next.value.event
        : plain;
    subscription.active = observationId;
    subscription.sequence++;
    try {
      const result = await connection.observe(
        {
          instanceId: connection.instance.instanceId,
          observationId,
          subscriptionId: subscription.id,
          streamId: subscription.streamId,
          sequence: String(subscription.sequence),
          handler: descriptor.handler,
          remainingMs: 30000,
          origin: next.value.origin,
          event,
        },
        next.value.admittedConfig,
      );
      if (result.status !== "observed") this.close(subscription, "disposed");
    } catch {
      this.close(subscription, "disposed");
    } finally {
      connection.release(next.allocation);
      next.release?.();
      delete subscription.active;
      this.settleIfIdle(connection.instance.instanceId);
    }
  }
  private settleIfIdle(instanceId: string): void {
    if (
      [...this.subscriptions.values()].some(
        (entry) =>
          entry.connection.instance.instanceId === instanceId &&
          (entry.active || entry.queue.length),
      )
    )
      return;
    for (const resolve of this.settlementWaiters.get(instanceId) ?? []) resolve();
    this.settlementWaiters.delete(instanceId);
  }
  closeConnection(instanceId: string, reason: Closed): void {
    this.withdrawn.delete(instanceId);
    for (const subscription of this.subscriptions.values())
      if (subscription.connection.instance.instanceId === instanceId)
        this.close(subscription, reason);
    for (const resolve of this.settlementWaiters.get(instanceId) ?? []) resolve();
    this.settlementWaiters.delete(instanceId);
  }
  private close(subscription: Subscription, reason: Closed, notify = true): void {
    if (subscription.closed) return;
    subscription.closed = true;
    this.subscriptions.delete(subscription.id);
    for (const pending of subscription.queue) {
      this.unreserve(subscription, pending.allocation);
      pending.release?.();
    }
    subscription.queue.length = 0;
    this.unreserve(subscription, subscription.id);
    // A kept subscription has no worker to fence, cancel or tell.
    if (!subscription.parked) subscription.connection.fence(subscription.id);
    if (subscription.active) subscription.connection.cancel(subscription.active, reason);
    this.wake();
    this.settleIfIdle(subscription.connection.instance.instanceId);
    if (notify && !subscription.parked)
      subscription.connection.closed({
        instanceId: subscription.connection.instance.instanceId,
        subscriptionId: subscription.id,
        streamId: subscription.streamId,
        lastSequence: String(subscription.sequence),
        reason,
      });
  }
}

/** A logical transition guard, never held as a mutex across callbacks. */
export class PluginCallbackGuard {
  private readonly active = new Set<string>();
  private readonly settled = new Set<string>();
  private readonly observers = new Map<string, number>();
  settle(runId: string): void {
    this.settled.add(runId);
  }
  async controller<T>(runId: string, callback: () => Promise<T>): Promise<T> {
    if (this.settled.has(runId)) throw new EffectRefusal("stale-scope");
    if (this.active.has(runId) || this.observers.has(runId)) throw new EffectRefusal("reentry");
    this.active.add(runId);
    try {
      return await callback();
    } finally {
      this.active.delete(runId);
    }
  }
  async observer<T>(runId: string, callback: () => Promise<T>): Promise<T> {
    if (this.active.has(runId)) throw new EffectRefusal("reentry");
    this.observers.set(runId, (this.observers.get(runId) ?? 0) + 1);
    try {
      return await callback();
    } finally {
      const remaining = (this.observers.get(runId) ?? 1) - 1;
      if (remaining) this.observers.set(runId, remaining);
      else this.observers.delete(runId);
    }
  }
}
