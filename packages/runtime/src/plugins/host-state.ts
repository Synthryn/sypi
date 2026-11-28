import {
  decodePluginHostFrame,
  encodePluginHostFrame,
  isPluginHostHandler,
  isPluginHostInstance,
  isPluginHostScope,
  negotiatePluginHost,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  PLUGIN_HOST_MAX_DEADLINE_MS,
  type PluginHostEnvelope,
  type PluginHostGrants,
  type PluginHostHandler,
  type PluginHostInstance,
  type PluginHostJson,
  type PluginHostLimits,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostRequest,
  type PluginHostScope,
  type PluginHostVersion,
  type PluginHostProtocol,
  type PluginHostFeature,
} from "../../../protocol/src/plugin-host-contract.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";

export type PluginHostPhase =
  | "starting"
  | "negotiated"
  | "ready"
  | "active"
  | "draining"
  | "cleanup-incomplete"
  | "stopped";
type Resource = "protocol" | "observer" | "cache" | "diagnostic" | "staged";
export interface PluginHostCapacity {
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
// Finite draft model policy, not machine capacity or a deployment default.
export const PLUGIN_HOST_MODEL_CAPACITY: PluginHostCapacity = Object.freeze({
  instances: 32,
  instancesPerProfile: 16,
  drainingPerPackageProfile: 2,
  protocolBytes: 2_097_152,
  protocolBytesPerInstance: 262_144,
  observers: 32,
  observerBytes: 1_048_576,
  observerBytesPerAllocation: 65_536,
  cachedViews: 128,
  cacheBytes: 2_097_152,
  cacheBytesPerAllocation: 65_536,
  diagnosticBytes: 524_288,
  diagnosticBytesPerInstance: 65_536,
  stagedRecords: 16,
  stagedBytes: 262_144,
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

function refuse(message: string): never {
  throw new Error(message);
}
function same(left: unknown, right: unknown): boolean {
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
function timestamp(value: number): boolean {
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

interface Pending {
  request: PluginHostRequest;
  readonly deadline: number;
  readonly allocation: string;
  sent: boolean;
}
interface Invocation {
  readonly scope: PluginHostScope;
  readonly handler: PluginHostHandler;
  readonly outputValid: (value: PluginHostJson) => boolean;
  readonly waiters: Set<string>;
  terminal: "pending" | "completed" | "cancelled" | "failed" | "unknown";
  cancelRequested: boolean;
  cancelDeadline?: number;
}
interface HandlerValidators {
  readonly input: (value: PluginHostJson) => boolean;
  readonly output: (value: PluginHostJson) => boolean;
}
export interface PluginHostModelReadiness {
  readonly packageCompatible: boolean;
  readonly currentAuthority: boolean;
  readonly registrationValidators: boolean;
}

/** Pure transcript/lifetime model: never starts processes, registers handlers, or executes callbacks. */
export class PluginHostStateModel {
  private readonly instance: PluginHostInstance;
  private readonly pending = new Map<string, Pending>();
  private readonly invocations = new Map<string, Invocation>();
  private readonly peerIds = new Set<string>();
  private readonly retainedIds: string[] = [];
  private readonly handlers = new Map<
    string,
    { readonly handler: PluginHostHandler; readonly validators: HandlerValidators }
  >();
  private readonly nonces = new Set<string>();
  private droppedDiagnostics = 0;
  private limits: PluginHostLimits = PLUGIN_HOST_BOOTSTRAP_LIMITS;
  private nextId = 0;
  private protocol: PluginHostProtocol = { major: 1, minor: 0 };
  private features: readonly PluginHostFeature[] = ["host.supervision.v1"];
  private contributionMode: ContributionMode | undefined;
  setContributionMode(mode: ContributionMode): void {
    if (this.contributionMode) refuse("contributions already negotiated");
    this.contributionMode = structuredClone(mode);
  }
  get decodeContext() {
    return {
      protocol: this.protocol,
      features: this.features,
      ...(this.contributionMode ? { contributionMode: this.contributionMode } : {}),
    };
  }
  private lastTraffic: number;
  private peerActive = 0;
  admitPeerRequest(id: string, control: boolean): boolean {
    if (!["active", "draining"].includes(this.phase)) refuse("plugin request out of phase");
    this.rememberPeer(id, control ? 0 : 4096);
    if (!control && this.peerActive >= 6) return false;
    if (!control) this.peerActive++;
    return true;
  }
  settlePeerRequest(control: boolean): void {
    if (!control) this.peerActive--;
  }
  private now: number;
  private readonly startupDeadline: number;
  private cleanupDeadline: number | undefined;
  private shutdownIssued = false;
  private dispatchFenced = false;
  private pingTombstone:
    | {
        readonly id: string;
        readonly nonce: string;
        readonly allocation: string;
        consumed: boolean;
      }
    | undefined;
  private readonly initializationWaiters = new Set<string>();
  private transportClosed = false;
  private retired = false;
  readonly ledger: PluginHostReservationModel;
  constructor(ledger: PluginHostReservationModel, instance: PluginHostInstance, startedAt: number) {
    this.ledger = ledger;
    if (!timestamp(startedAt) || !isPluginHostInstance(instance))
      refuse("invalid host model admission");
    this.instance = structuredClone(instance);
    ledger.reserve(instance);
    this.now = startedAt;
    this.lastTraffic = startedAt;
    this.startupDeadline = startedAt + 10_000;
  }
  get phase(): PluginHostPhase {
    return this.retired ? "stopped" : this.ledger.phase(this.instance.instanceId);
  }
  /** Whether a deadline can expire within seconds: anything but a settled, active host with nothing in flight. */
  get hasLiveDeadlines(): boolean {
    return (
      this.phase !== "active" ||
      this.pending.size > 0 ||
      [...this.invocations.values()].some((item) => item.terminal === "pending")
    );
  }
  private clock(now: number): void {
    if (!timestamp(now) || now < this.now) refuse("nonmonotonic model clock");
    this.now = now;
  }
  private allocation(key: string): string {
    return `${this.instance.instanceId}:${key}`;
  }
  private rememberPeer(id: string, reservedBytes = 0): void {
    if (this.peerIds.has(id)) refuse("duplicate peer request");
    const key = this.allocation(`peer:${id}`);
    this.ledger.allocate(
      this.instance.instanceId,
      key,
      "protocol",
      new TextEncoder().encode(id).length,
      reservedBytes,
    );
    this.peerIds.add(id);
    this.retainedIds.push(key);
  }
  private id(): string {
    const id = `h:${this.nextId.toString(36)}`;
    if (
      new TextEncoder().encode(id).length > this.limits.identifierBytes ||
      !Number.isSafeInteger(this.nextId + 1)
    ) {
      this.drain("failed", this.now);
      return refuse("request namespace exhausted");
    }
    this.nextId++;
    return id;
  }
  private enqueue<M extends PluginHostMethod>(
    method: M,
    params: PluginHostMethodMap[M]["params"],
    deadline: number,
    outputCapacity = this.limits.frameBytes,
  ): PluginHostRequest {
    if (this.transportClosed) refuse("transport closed");
    const request = { jsonrpc: "2.0", id: this.id(), method, params } as PluginHostRequest;
    const bytes = encodePluginHostFrame(request, {
      direction: "host-to-plugin",
      limits: this.limits,
      ...this.decodeContext,
    });
    if (bytes.length > outputCapacity)
      refuse("plugin output backpressure exceeded normal capacity");
    const allocation = this.allocation(`request:${request.id}`);
    this.ledger.allocate(
      this.instance.instanceId,
      allocation,
      "protocol",
      bytes.length,
      method === "plugin.invoke" && this.features.includes("host.effects.v1") ? 4096 : 0,
    );
    this.pending.set(request.id, {
      request: structuredClone(request),
      deadline,
      allocation,
      sent: false,
    });
    return request;
  }
  handshake(
    frame: Uint8Array,
    hostVersion: PluginHostVersion,
    grants: PluginHostGrants,
    now: number,
    supportedCapabilities?: ReadonlySet<PluginHostFeature>,
  ): PluginHostEnvelope {
    this.clock(now);
    try {
      if (this.phase !== "starting" || now >= this.startupDeadline)
        refuse("handshake out of order");
      const request = decodePluginHostFrame(frame, { direction: "plugin-to-host" });
      if (!("method" in request) || request.method !== "host.handshake")
        refuse("handshake required");
      this.rememberPeer(request.id);
      const response = negotiatePluginHost(
        request,
        this.instance,
        hostVersion,
        grants,
        supportedCapabilities,
      );
      if ("error" in response) {
        this.fail(now);
        return response;
      }
      this.limits = response.result.limits;
      this.protocol = response.result.protocol;
      this.features = response.result.features;
      this.ledger.transition(this.instance.instanceId, "negotiated");
      this.lastTraffic = now;
      return response;
    } catch (cause) {
      this.fail(now);
      throw cause;
    }
  }
  ready(frame: Uint8Array, evidence: PluginHostModelReadiness, now: number): PluginHostEnvelope {
    this.clock(now);
    try {
      if (this.phase !== "negotiated" || now >= this.startupDeadline) refuse("ready out of order");
      const request = decodePluginHostFrame(frame, {
        direction: "plugin-to-host",
        limits: this.limits,
        ...this.decodeContext,
      });
      if (
        !("method" in request) ||
        request.method !== "host.ready" ||
        request.params.instanceId !== this.instance.instanceId
      )
        refuse("invalid readiness identity");
      this.rememberPeer(request.id);
      const accepted =
        request.params.status === "ready" &&
        evidence.packageCompatible &&
        evidence.currentAuthority &&
        evidence.registrationValidators;
      const response: PluginHostEnvelope = {
        jsonrpc: "2.0",
        id: request.id,
        result: {
          instanceId: this.instance.instanceId,
          status: accepted ? "validated" : "rejected",
        },
      };
      encodePluginHostFrame(response, {
        direction: "host-to-plugin",
        responseMethod: "host.ready",
        limits: this.limits,
        ...this.decodeContext,
      });
      if (accepted) this.ledger.transition(this.instance.instanceId, "ready");
      else this.fail(now);
      this.lastTraffic = now;
      return response;
    } catch (cause) {
      this.fail(now);
      throw cause;
    }
  }
  activateModel(): void {
    this.ledger.transition(this.instance.instanceId, "active");
  }
  registerHandlerModel(handler: PluginHostHandler, validators: HandlerValidators): void {
    if (
      !["starting", "negotiated", "active"].includes(this.phase) ||
      !isPluginHostHandler(handler) ||
      this.handlers.has(handler.id) ||
      this.handlers.size >= 128 ||
      typeof validators.input !== "function" ||
      typeof validators.output !== "function"
    )
      refuse("invalid model handler registration");
    const allocation = this.allocation(`handler:${handler.id}`);
    this.ledger.allocate(
      this.instance.instanceId,
      allocation,
      "protocol",
      new TextEncoder().encode(JSON.stringify(handler)).length,
    );
    this.retainedIds.push(allocation);
    this.handlers.set(handler.id, { handler: structuredClone(handler), validators });
  }
  attachInitializationWaiter(waiter: string): void {
    if (
      !["starting", "negotiated", "ready"].includes(this.phase) ||
      this.initializationWaiters.has(waiter) ||
      this.initializationWaiters.size >= 32
    )
      refuse("invalid initialization waiter");
    this.ledger.reference(this.instance.instanceId);
    this.initializationWaiters.add(waiter);
  }
  detachInitializationWaiter(waiter: string): void {
    if (!this.initializationWaiters.delete(waiter)) refuse("unknown initialization waiter");
    this.ledger.unreference(this.instance.instanceId);
  }
  callback<M extends "plugin.observe" | "plugin.observe.cancel" | "plugin.view.action">(
    method: M,
    params: PluginHostMethodMap[M]["params"],
    now: number,
    outputCapacity: number,
  ): PluginHostRequest {
    this.clock(now);
    if (this.phase !== "active" || this.dispatchFenced || this.shutdownIssued)
      refuse("callback unavailable");
    if (params.instanceId !== this.instance.instanceId) refuse("callback instance mismatch");
    const control = method === "plugin.observe.cancel";
    if (
      !control &&
      [...this.pending.values()].filter(
        (item) =>
          item.request.method === "plugin.observe" || item.request.method === "plugin.view.action",
      ).length >= 6
    )
      refuse("callback capacity unavailable");
    const remaining = "remainingMs" in params ? params.remainingMs : 1000;
    return this.enqueue(method, params, now + remaining, outputCapacity);
  }

  /** Check current transport output capacity before retaining invocation references or waiters. */
  invoke(
    invocationId: string,
    scope: PluginHostScope,
    handler: PluginHostHandler,
    input: PluginHostJson,
    validators: HandlerValidators,
    remainingMs: number,
    waiter: string,
    now: number,
    occurrenceId?: string,
    outputCapacity = () => this.limits.frameBytes,
  ): PluginHostRequest {
    this.clock(now);
    if (
      this.phase !== "active" ||
      this.invocations.has(invocationId) ||
      !isPluginHostScope(scope) ||
      !isPluginHostHandler(handler) ||
      !["runtimeId", "profileId", "generation"].every(
        (key) =>
          scope[key as keyof PluginHostScope] ===
          this.instance[key as "runtimeId" | "profileId" | "generation" | "configRevision"],
      )
    )
      refuse("invocation identity unavailable");
    const registered = this.handlers.get(handler.id);
    if (!registered) refuse("unknown handler");
    if (
      !same(handler, registered.handler) ||
      validators.input !== registered.validators.input ||
      validators.output !== registered.validators.output
    )
      refuse("stale handler contract");
    if (
      [...this.pending.values()].filter(
        (item) => item.request.method === "plugin.invoke" && !item.sent,
      ).length >= 32
    )
      refuse("invocation capacity unavailable");
    if (
      !Number.isSafeInteger(remainingMs) ||
      remainingMs < 1 ||
      remainingMs > PLUGIN_HOST_MAX_DEADLINE_MS ||
      !validators.input(input)
    )
      refuse("invalid invocation input");
    const historyAllocation = this.allocation(`invocation:${invocationId}`);
    this.ledger.allocate(
      this.instance.instanceId,
      historyAllocation,
      "protocol",
      new TextEncoder().encode(JSON.stringify({ invocationId, scope, handler, waiter })).length,
    );
    let request: PluginHostRequest;
    try {
      request = this.enqueue(
        "plugin.invoke",
        {
          instanceId: this.instance.instanceId,
          invocationId,
          scope,
          handler,
          remainingMs,
          input,
          ...(occurrenceId ? { occurrenceId } : {}),
        },
        now + remainingMs,
        outputCapacity(),
      );
    } catch (cause) {
      this.ledger.releaseAllocation(this.instance.instanceId, historyAllocation);
      throw cause;
    }
    this.retainedIds.push(historyAllocation);
    this.ledger.reference(this.instance.instanceId);
    this.invocations.set(invocationId, {
      scope: structuredClone(scope),
      handler: structuredClone(handler),
      outputValid: validators.output,
      waiters: new Set([waiter]),
      terminal: "pending",
      cancelRequested: false,
    });
    return request;
  }
  attachWaiter(invocationId: string, scope: PluginHostScope, waiter: string): void {
    const invocation = this.invocations.get(invocationId);
    if (
      !invocation ||
      invocation.terminal !== "pending" ||
      !same(scope, invocation.scope) ||
      invocation.waiters.has(waiter) ||
      invocation.waiters.size >= 32
    )
      refuse("invalid shared waiter");
    invocation.waiters.add(waiter);
  }
  detachWaiter(invocationId: string, scope: PluginHostScope, waiter: string): void {
    const invocation = this.invocations.get(invocationId);
    if (!invocation || !same(scope, invocation.scope) || !invocation.waiters.delete(waiter))
      refuse("waiter ownership mismatch");
  }
  cancel(
    invocationId: string,
    scope: PluginHostScope,
    reason: PluginHostMethodMap["plugin.cancel"]["params"]["reason"],
    now: number,
  ): PluginHostRequest | undefined {
    this.clock(now);
    const invocation = this.invocations.get(invocationId);
    if (!invocation || !same(invocation.scope, scope)) refuse("cancellation ownership mismatch");
    if (invocation.terminal !== "pending") refuse("invocation already terminal");
    const original = [...this.pending.values()].find(
      (item) =>
        item.request.method === "plugin.invoke" &&
        item.request.params.invocationId === invocationId,
    );
    if (!original) refuse("missing invocation correlation");
    if (!original.sent) {
      this.remove(original.request.id);
      this.terminal(invocationId, "cancelled");
      return undefined;
    }
    if ([...this.pending.values()].some((item) => item.request.method === "plugin.cancel"))
      refuse("cancel slot unavailable");
    const deadline = invocation.cancelDeadline ?? now + 2_000;
    if (now >= deadline) {
      this.fail(now);
      return refuse("cancellation grace expired");
    }
    const request = this.enqueue(
      "plugin.cancel",
      { instanceId: this.instance.instanceId, invocationId, scope, reason },
      deadline,
    );
    invocation.cancelRequested = true;
    invocation.cancelDeadline = deadline;
    return request;
  }
  markSent(requestId: string, now: number): PluginHostRequest {
    this.clock(now);
    const pending = this.pending.get(requestId) ?? refuse("unknown outgoing request");
    if (now >= pending.deadline || pending.sent) refuse("expired or duplicate send");
    if (pending.request.method === "plugin.invoke") {
      const invocation = this.invocations.get(pending.request.params.invocationId);
      if (
        this.dispatchFenced ||
        this.shutdownIssued ||
        !["active", "draining"].includes(this.phase) ||
        !invocation ||
        invocation.terminal !== "pending" ||
        invocation.cancelRequested
      )
        refuse("invocation dispatch fenced");
      if (
        [...this.pending.values()].filter(
          (item) => item.request.method === "plugin.invoke" && item.sent,
        ).length >= 6
      )
        refuse("invoke wire slots unavailable");
      pending.request = {
        ...pending.request,
        params: { ...pending.request.params, remainingMs: pending.deadline - now },
      };
    }
    pending.sent = true;
    return structuredClone(pending.request);
  }
  ping(nonce: string, now: number): PluginHostRequest {
    this.clock(now);
    if (
      this.phase !== "active" ||
      now - this.lastTraffic < 30_000 ||
      [...this.pending.values()].some((item) =>
        ["plugin.ping", "plugin.shutdown"].includes(item.request.method),
      )
    )
      refuse("ping unavailable");
    if (this.nonces.has(nonce)) refuse("duplicate ping nonce");
    const allocation = this.allocation(`nonce:${nonce}`);
    this.ledger.allocate(
      this.instance.instanceId,
      allocation,
      "protocol",
      new TextEncoder().encode(nonce).length,
    );
    let request: PluginHostRequest;
    try {
      request = this.enqueue(
        "plugin.ping",
        { instanceId: this.instance.instanceId, nonce },
        now + 5_000,
      );
    } catch (cause) {
      this.ledger.releaseAllocation(this.instance.instanceId, allocation);
      throw cause;
    }
    this.retainedIds.push(allocation);
    this.nonces.add(nonce);
    return request;
  }
  drain(reason: "drained" | "failed" | "revoked", now: number): void {
    this.clock(now);
    if (this.phase === "stopped") refuse("instance already retired");
    if (reason !== "drained" && this.cleanupDeadline === undefined)
      this.cleanupDeadline = now + 5_000;
    if (this.phase !== "draining" && this.phase !== "cleanup-incomplete") {
      try {
        this.ledger.transition(this.instance.instanceId, "draining");
      } catch {
        this.ledger.transition(this.instance.instanceId, "cleanup-incomplete");
      }
    }
    if (reason !== "drained") {
      this.dispatchFenced = true;
      for (const invocation of this.invocations.values()) invocation.cancelRequested = true;
      for (const [id, pending] of this.pending) {
        if (pending.request.method !== "plugin.invoke" || pending.sent) continue;
        this.remove(id);
        const invocationId = pending.request.params.invocationId;
        if (this.invocations.get(invocationId)?.terminal === "pending")
          this.terminal(invocationId, reason === "failed" ? "unknown" : "cancelled");
      }
    }
  }
  shutdown(reason: "drained" | "failed" | "revoked", now: number): PluginHostRequest {
    this.drain(reason, now);
    if (this.shutdownIssued) refuse("shutdown already issued");
    if (
      reason === "drained" &&
      ([...this.invocations.values()].some((item) => item.terminal === "pending") ||
        this.initializationWaiters.size)
    )
      refuse("references not drained");
    if (this.cleanupDeadline === undefined) this.cleanupDeadline = now + 5_000;
    const ping = [...this.pending.values()].find((item) => item.request.method === "plugin.ping");
    let tombstone: typeof this.pingTombstone;
    if (ping?.sent && ping.request.method === "plugin.ping") {
      const allocation = this.allocation("superseded-ping");
      const value = {
        requestId: ping.request.id,
        instanceId: this.instance.instanceId,
        nonce: ping.request.params.nonce,
        disposition: "awaiting-late",
      };
      this.ledger.allocate(
        this.instance.instanceId,
        allocation,
        "protocol",
        new TextEncoder().encode(JSON.stringify(value)).length,
      );
      tombstone = {
        id: ping.request.id,
        nonce: ping.request.params.nonce,
        allocation,
        consumed: false,
      };
    }
    // Reserve the replacement before touching the pending ping, including its original deadline.
    let request: PluginHostRequest;
    try {
      request = this.enqueue(
        "plugin.shutdown",
        { instanceId: this.instance.instanceId, reason },
        this.cleanupDeadline ?? refuse("missing cleanup deadline"),
      );
    } catch (cause) {
      if (tombstone) this.ledger.releaseAllocation(this.instance.instanceId, tombstone.allocation);
      throw cause;
    }
    if (ping) this.remove(ping.request.id);
    this.pingTombstone = tombstone;
    this.shutdownIssued = true;
    return request;
  }
  private remove(id: string): void {
    const item = this.pending.get(id) ?? refuse("unknown pending request");
    this.ledger.releaseAllocation(this.instance.instanceId, item.allocation);
    this.pending.delete(id);
  }
  private terminal(id: string, outcome: Invocation["terminal"]): void {
    const invocation = this.invocations.get(id) ?? refuse("unknown invocation");
    if (invocation.terminal !== "pending") refuse("duplicate invocation terminal");
    invocation.terminal = outcome;
    this.ledger.unreference(this.instance.instanceId);
  }
  receive(frame: Uint8Array, now: number): "response" | "superseded-ping" | "diagnostic-discarded" {
    this.clock(now);
    try {
      if (
        ["starting", "stopped", "cleanup-incomplete"].includes(this.phase) ||
        this.transportClosed
      )
        refuse("protocol unavailable");
      // Inspect correlation only after bounded strict parsing; validate its exact schema before mutation.
      if (frame.length > this.limits.frameBytes) refuse("oversized response");
      const raw = parseControlFrame(frame).value;
      const rawId =
        raw !== null && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { readonly id?: unknown }).id
          : undefined;
      const method =
        typeof rawId === "string" && rawId !== this.pingTombstone?.id
          ? this.pending.get(rawId)?.request.method
          : "plugin.ping";
      const candidate = decodePluginHostFrame(frame, {
        direction: "plugin-to-host",
        ...(method === undefined ? {} : { responseMethod: method }),
        limits: this.limits,
        ...this.decodeContext,
      });
      if ("method" in candidate) {
        if (
          candidate.method !== "plugin.diagnostic" ||
          candidate.params.instanceId !== this.instance.instanceId ||
          (candidate.params.invocationId !== undefined &&
            !this.invocations.has(candidate.params.invocationId))
        )
          refuse("diagnostic identity mismatch");
        this.droppedDiagnostics = Math.min(Number.MAX_SAFE_INTEGER, this.droppedDiagnostics + 1);
        this.lastTraffic = now;
        return "diagnostic-discarded";
      }
      const tombstone = this.pingTombstone;
      if (tombstone && candidate.id === tombstone.id) {
        if (
          tombstone.consumed ||
          ("result" in candidate &&
            !same(candidate.result, {
              instanceId: this.instance.instanceId,
              nonce: tombstone.nonce,
              status: "alive",
            }))
        )
          refuse("invalid superseded ping");
        tombstone.consumed = true;
        return "superseded-ping";
      }
      const pending = candidate.id === null ? undefined : this.pending.get(candidate.id);
      if (!pending || !pending.sent) refuse("uncorrelated response");
      const response = decodePluginHostFrame(frame, {
        direction: "plugin-to-host",
        responseMethod: pending.request.method,
        limits: this.limits,
        ...this.decodeContext,
      });
      if ("method" in response) refuse("response required");
      if (now >= pending.deadline) refuse("late response");
      if ("result" in response) {
        const result = response.result;
        if (!("instanceId" in result) || result.instanceId !== this.instance.instanceId)
          refuse("response instance mismatch");
        if (
          pending.request.method === "plugin.ping" &&
          (!("nonce" in result) || result.nonce !== pending.request.params.nonce)
        )
          refuse("ping nonce mismatch");
        if (
          (pending.request.method === "plugin.observe" ||
            pending.request.method === "plugin.observe.cancel") &&
          (!("observationId" in result) ||
            result.observationId !== pending.request.params.observationId)
        )
          refuse("response observation mismatch");
        if (
          pending.request.method === "plugin.view.action" &&
          (!("invocationId" in result) ||
            result.invocationId !== pending.request.params.invocationId)
        )
          refuse("response action mismatch");
        if (
          pending.request.method === "plugin.invoke" ||
          pending.request.method === "plugin.cancel"
        ) {
          const invocationId = pending.request.params.invocationId;
          if (!("invocationId" in result) || result.invocationId !== invocationId)
            refuse("response invocation mismatch");
          const invocation = this.invocations.get(invocationId) ?? refuse("unknown invocation");
          if (pending.request.method === "plugin.invoke") {
            if (!("status" in result)) refuse("missing invocation status");
            if (result.status === "completed") {
              if (!("output" in result) || !invocation.outputValid(result.output))
                refuse("invalid handler output");
              this.terminal(invocationId, invocation.cancelRequested ? "unknown" : "completed");
            } else if (result.status === "cancelled" || result.status === "failed")
              this.terminal(
                invocationId,
                "effects" in result && result.effects === "none" ? result.status : "unknown",
              );
          }
        }
      } else if (pending.request.method === "plugin.invoke")
        this.terminal(pending.request.params.invocationId, "unknown");
      else if (pending.request.method === "plugin.ping") this.fail(now);
      this.remove(pending.request.id);
      this.lastTraffic = now;
      return "response";
    } catch (cause) {
      this.fail(now);
      throw cause;
    }
  }
  tick(now: number): void {
    this.clock(now);
    if (
      (["starting", "negotiated"].includes(this.phase) && now >= this.startupDeadline) ||
      [...this.pending.values()].some((item) => now >= item.deadline) ||
      [...this.invocations.values()].some(
        (item) =>
          item.terminal === "pending" &&
          item.cancelDeadline !== undefined &&
          now >= item.cancelDeadline,
      )
    )
      this.fail(now);
    if (
      this.cleanupDeadline !== undefined &&
      now >= this.cleanupDeadline &&
      this.phase !== "cleanup-incomplete"
    )
      this.ledger.transition(this.instance.instanceId, "cleanup-incomplete");
  }
  fail(now: number): void {
    this.drain("failed", now);
    for (const [id, invocation] of this.invocations)
      if (invocation.terminal === "pending") this.terminal(id, "unknown");
  }
  outcome(invocationId: string): Invocation["terminal"] {
    return this.invocations.get(invocationId)?.terminal ?? refuse("unknown invocation");
  }
  get diagnosticsDropped(): number {
    return this.droppedDiagnostics;
  }
  /** Explicit inert retirement record: caller must supply real backend proof at a future effect join. */
  retireModel(receipt: PluginHostModelRetirement): void {
    if (
      !["draining", "cleanup-incomplete"].includes(this.phase) ||
      receipt.instanceId !== this.instance.instanceId ||
      receipt.generation !== this.instance.generation ||
      !receipt.transportClosed ||
      !receipt.handlesClosed ||
      !receipt.ownedTreeReconciled ||
      !receipt.invocationsReconciled ||
      this.initializationWaiters.size ||
      [...this.invocations.values()].some((item) => item.terminal === "pending")
    )
      refuse("model retirement incomplete");
    const allocations = [...this.pending.values()]
      .map((item) => item.allocation)
      .concat(this.retainedIds);
    if (this.pingTombstone) allocations.push(this.pingTombstone.allocation);
    if (!this.ledger.ownsOnlyAllocations(this.instance.instanceId, allocations))
      refuse("retained external allocations");
    for (const id of this.pending.keys()) this.remove(id);
    for (const key of this.retainedIds)
      this.ledger.releaseAllocation(this.instance.instanceId, key);
    this.retainedIds.length = 0;
    if (this.pingTombstone) {
      this.ledger.releaseAllocation(this.instance.instanceId, this.pingTombstone.allocation);
      this.pingTombstone = undefined;
    }
    this.ledger.retire(receipt);
    this.transportClosed = true;
    this.retired = true;
  }
}
