import { type PluginHostInstance } from "../../../protocol/src/plugin-host-contract.ts";
import { isPluginHostInstance } from "../../../protocol/src/plugin-host-guards.ts";
import type { PluginHostPhase } from "./host-state.ts";

type Resource = "protocol" | "observer" | "cache" | "diagnostic" | "staged";

interface PluginHostCapacity {
  readonly instances: number;
  readonly instancesPerProfile: number;
  readonly drainingPerPackageProfile: number;
  readonly protocolBytes: number;
  readonly protocolBytesPerInstance: number;
  readonly observers: number;
  readonly observerBytes: number;
  readonly observerBytesPerAllocation: number;
  readonly cachedViews: number;
  readonly cacheBytes: number;
  readonly cacheBytesPerAllocation: number;
  readonly diagnosticBytes: number;
  readonly diagnosticBytesPerInstance: number;
  readonly stagedRecords: number;
  readonly stagedBytes: number;
  readonly stagedBytesPerAllocation: number;
}

// Finite draft model policy, not machine capacity or a deployment default. A profile may enable 64
// packages, and a refresh runs the candidate graph beside the selected one, so `instances` is twice
// the per-profile cap; every aggregate below scales with it (four times the former 32-instance sizes).
export const PLUGIN_HOST_MODEL_CAPACITY: PluginHostCapacity = Object.freeze({
  instances: 128,
  instancesPerProfile: 64,
  drainingPerPackageProfile: 2,
  protocolBytes: 8_388_608,
  protocolBytesPerInstance: 262_144,
  observers: 128,
  observerBytes: 4_194_304,
  observerBytesPerAllocation: 65_536,
  cachedViews: 512,
  cacheBytes: 8_388_608,
  cacheBytesPerAllocation: 65_536,
  diagnosticBytes: 2_097_152,
  diagnosticBytesPerInstance: 65_536,
  stagedRecords: 64,
  stagedBytes: 1_048_576,
  stagedBytesPerAllocation: 16_384,
});

export interface PluginHostModelRetirement {
  readonly instanceId: string;
  readonly generation: string;
  readonly transportClosed: boolean;
  readonly handlesClosed: boolean;
  readonly ownedTreeReconciled: boolean;
  readonly invocationsReconciled: boolean;
}

interface Reservation {
  readonly instance: PluginHostInstance;
  phase: PluginHostPhase;
  references: number;
}

interface Allocation {
  readonly instanceId: string;
  readonly resource: Resource;
  readonly bytes: number;
}

/** More plugins enabled for one profile than the host runs; the message is meant for the person. */
export class PluginLimitError extends Error {
  constructor(enabled: number, max: number) {
    super(`Plugin limit reached: ${enabled} enabled for this profile (max ${max})`);
  }
}

export function refuse(message: string): never {
  throw new Error(message);
}

export function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  const a = Object.entries(left);
  const b = Object.entries(right);
  return (
    a.length === b.length &&
    a.every(
      ([key, value]) =>
        Object.hasOwn(right, key) && same(value, (right as Record<string, unknown>)[key]),
    )
  );
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

export function timestamp(value: number): boolean {
  return count(value) && value <= Number.MAX_SAFE_INTEGER - 120_000;
}

/** One inert ledger for all generations/profiles. Receipts are model inputs, never OS cleanup proof. */
export class PluginHostReservationModel {
  private readonly reservations = new Map<string, Reservation>();
  private readonly allocations = new Map<string, Allocation>();
  readonly capacity: PluginHostCapacity;
  constructor(capacity: PluginHostCapacity = PLUGIN_HOST_MODEL_CAPACITY) {
    if (!Object.values(capacity).every(count)) refuse("invalid host model capacity");
    this.capacity = Object.freeze({ ...capacity });
  }
  reserve(instance: PluginHostInstance): void {
    if (!isPluginHostInstance(instance) || this.reservations.has(instance.instanceId))
      refuse("invalid or duplicate instance");
    if (
      this.reservations.size >= this.capacity.instances ||
      [...this.reservations.values()].filter(
        (item) => item.instance.profileId === instance.profileId,
      ).length >= this.capacity.instancesPerProfile
    )
      refuse("instance capacity unavailable");
    this.reservations.set(instance.instanceId, {
      instance: structuredClone(instance),
      phase: "starting",
      references: 0,
    });
  }
  private owned(instanceId: string): Reservation {
    return this.reservations.get(instanceId) ?? refuse("unknown instance reservation");
  }
  phase(instanceId: string): PluginHostPhase {
    return this.owned(instanceId).phase;
  }
  transition(instanceId: string, next: PluginHostPhase): void {
    const item = this.owned(instanceId);
    const allowed: Record<PluginHostPhase, readonly PluginHostPhase[]> = {
      starting: ["negotiated", "draining", "cleanup-incomplete"],
      negotiated: ["ready", "draining", "cleanup-incomplete"],
      ready: ["active", "draining", "cleanup-incomplete"],
      active: ["draining", "cleanup-incomplete"],
      draining: ["cleanup-incomplete"],
      "cleanup-incomplete": [],
      stopped: [],
    };
    if (!allowed[item.phase].includes(next)) refuse("invalid host lifecycle transition");
    if (next === "draining") {
      const draining = [...this.reservations.values()].filter(
        (other) =>
          (other.phase === "draining" || other.phase === "cleanup-incomplete") &&
          other.instance.profileId === item.instance.profileId &&
          other.instance.package.origin === item.instance.package.origin &&
          other.instance.package.id === item.instance.package.id,
      );
      if (draining.length >= this.capacity.drainingPerPackageProfile)
        refuse("draining capacity unavailable");
    }
    item.phase = next;
  }
  reference(instanceId: string): void {
    const item = this.owned(instanceId);
    if (!Number.isSafeInteger(item.references + 1)) refuse("reference capacity unavailable");
    item.references++;
  }
  unreference(instanceId: string): void {
    const item = this.owned(instanceId);
    if (item.references === 0) refuse("reference underflow");
    item.references--;
  }
  allocate(
    instanceId: string,
    key: string,
    resource: Resource,
    bytes: number,
    reservedBytes = 0,
  ): void {
    if (resource !== "staged") this.owned(instanceId);
    if (!count(bytes) || !count(reservedBytes) || this.allocations.has(key))
      refuse("invalid or duplicate allocation");
    const retained = [...this.allocations.values()].filter((item) => item.resource === resource);
    const local = retained
      .filter((item) => item.instanceId === instanceId)
      .reduce((sum, item) => sum + item.bytes, 0);
    const total = retained.reduce((sum, item) => sum + item.bytes, 0);
    const limits: Record<Resource, readonly [number, number, number]> = {
      protocol: [
        this.capacity.protocolBytes,
        this.capacity.protocolBytesPerInstance,
        Number.MAX_SAFE_INTEGER,
      ],
      observer: [
        this.capacity.observerBytes,
        this.capacity.observerBytesPerAllocation,
        this.capacity.observers,
      ],
      cache: [
        this.capacity.cacheBytes,
        this.capacity.cacheBytesPerAllocation,
        this.capacity.cachedViews,
      ],
      diagnostic: [
        this.capacity.diagnosticBytes,
        this.capacity.diagnosticBytesPerInstance,
        Number.MAX_SAFE_INTEGER,
      ],
      staged: [
        this.capacity.stagedBytes,
        this.capacity.stagedBytesPerAllocation,
        this.capacity.stagedRecords,
      ],
    };
    const [aggregate, perAllocation, entries] = limits[resource];
    if (
      total + bytes + reservedBytes > aggregate ||
      bytes > perAllocation ||
      retained.length >= entries ||
      ((resource === "protocol" || resource === "diagnostic") &&
        local + bytes + reservedBytes > perAllocation)
    )
      refuse("resource capacity unavailable");
    this.allocations.set(key, { instanceId, resource, bytes });
  }
  stageDemand(instance: PluginHostInstance): void {
    if (!isPluginHostInstance(instance)) refuse("invalid staged identity");
    this.allocate(
      instance.instanceId,
      `staged:${instance.instanceId}`,
      "staged",
      new TextEncoder().encode(JSON.stringify(instance)).length,
    );
  }
  retireStagedDemand(instanceId: string): void {
    this.releaseAllocation(instanceId, `staged:${instanceId}`);
  }
  releaseAllocation(instanceId: string, key: string): void {
    const item = this.allocations.get(key);
    if (!item || item.instanceId !== instanceId) refuse("allocation ownership mismatch");
    this.allocations.delete(key);
  }
  ownsOnlyAllocations(instanceId: string, keys: readonly string[]): boolean {
    return [...this.allocations.entries()].every(
      ([key, item]) => item.instanceId !== instanceId || keys.includes(key),
    );
  }
  retire(receipt: PluginHostModelRetirement): void {
    const item = this.owned(receipt.instanceId);
    if (
      receipt.generation !== item.instance.generation ||
      !["draining", "cleanup-incomplete"].includes(item.phase) ||
      !receipt.transportClosed ||
      !receipt.handlesClosed ||
      !receipt.ownedTreeReconciled ||
      !receipt.invocationsReconciled ||
      item.references !== 0 ||
      [...this.allocations.values()].some(
        (allocation) => allocation.instanceId === receipt.instanceId,
      )
    )
      refuse("retirement incomplete");
    this.reservations.delete(receipt.instanceId);
  }
  snapshot(): { readonly instances: number; readonly allocations: number; readonly bytes: number } {
    return {
      instances: this.reservations.size,
      allocations: this.allocations.size,
      bytes: [...this.allocations.values()].reduce((sum, item) => sum + item.bytes, 0),
    };
  }
}
