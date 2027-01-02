import {
  type PluginHostRequest,
  type PluginHostScope,
  type PluginHostHandler,
  type PluginHostJson,
  type PluginHostInstance,
  type PluginHostLimits,
  PLUGIN_HOST_BOOTSTRAP_LIMITS,
  type PluginHostProtocol,
  type PluginHostFeature,
  type PluginHostMethod,
  type PluginHostMethodMap,
  type PluginHostVersion,
  type PluginHostGrants,
  type PluginHostEnvelope,
  PLUGIN_HOST_MAX_DEADLINE_MS,
} from "../../../protocol/src/plugin-host-contract.ts";
import {
  isPluginHostInstance,
  isPluginHostHandler,
  isPluginHostScope,
} from "../../../protocol/src/plugin-host-guards.ts";
import {
  encodePluginHostFrame,
  decodePluginHostFrame,
  negotiatePluginHost,
} from "../../../protocol/src/plugin-host-codec.ts";
import type { ContributionMode } from "../../../protocol/src/plugin-contribution-contract.ts";
import {
  refuse,
  timestamp,
  same,
  type PluginHostReservationModel,
  type PluginHostModelRetirement,
} from "./host-reservations.ts";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";

export type PluginHostPhase =
  | "starting"
  | "negotiated"
  | "ready"
  | "active"
  | "draining"
  | "cleanup-incomplete"
  | "stopped";

interface Pending {
  request: PluginHostRequest;
  readonly deadline: number;
  readonly allocation: string;
  sent: boolean;
}

type Settled = "completed" | "cancelled" | "failed" | "unknown";

interface Invocation {
  readonly scope: PluginHostScope;
  readonly outputValid: (value: PluginHostJson) => boolean;
  readonly waiters: Set<string>;
  readonly allocation: string;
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

/** More than can be open at once, so what just ended is still known when its result is read. */
const REMEMBERED = 256;

/** The latest ended ids with what became of them; the oldest makes room for the next. */
class RecentIds<T> {
  private readonly ids = new Map<string, T>();
  has(id: string): boolean {
    return this.ids.has(id);
  }
  get(id: string): T | undefined {
    return this.ids.get(id);
  }
  add(id: string, value: T): void {
    this.ids.set(id, value);
    if (this.ids.size <= REMEMBERED) return;
    const [oldest] = this.ids.keys();
    if (oldest !== undefined) this.ids.delete(oldest);
  }
}

/** A model of the protocol and lifetime: it never starts processes or runs callbacks. */
export class PluginHostStateModel {
  private readonly instance: PluginHostInstance;
  private readonly pending = new Map<string, Pending>();
  /** Calls still running; a settled one leaves only its outcome. */
  private readonly invocations = new Map<string, Invocation>();
  private readonly settled = new RecentIds<Settled>();
  /** The plugin's open requests, each with its allocation. */
  private readonly peers = new Map<string, string>();
  private readonly settledPeers = new RecentIds<true>();
  private readonly retainedIds: string[] = [];
  private readonly handlers = new Map<
    string,
    { readonly handler: PluginHostHandler; readonly validators: HandlerValidators }
  >();
  private readonly nonces = new RecentIds<true>();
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
  private peerAwaiting = 0;
  /** A wait on a child does no work, so it has its own cap, as large as the widest child pool. */
  admitPeerRequest(id: string, control: boolean, awaits = false): boolean {
    if (!["active", "draining"].includes(this.phase)) refuse("plugin request out of phase");
    this.openPeer(id, control ? 0 : 4096);
    if (awaits ? this.peerAwaiting >= 16 : !control && this.peerActive >= 6) {
      this.closePeer(id);
      return false;
    }
    if (awaits) this.peerAwaiting++;
    else if (!control) this.peerActive++;
    return true;
  }
  settlePeerRequest(id: string, control: boolean, awaits = false): void {
    this.closePeer(id);
    if (awaits) this.peerAwaiting--;
    else if (!control) this.peerActive--;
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
  /** False only for a settled, active host with nothing in flight. */
  get hasLiveDeadlines(): boolean {
    return this.phase !== "active" || this.pending.size > 0 || this.invocations.size > 0;
  }
  /** Like `hasLiveDeadlines`, but an outstanding ping is not work, or it would reset the idle window. */
  get hasLiveWork(): boolean {
    return (
      this.phase !== "active" ||
      this.invocations.size > 0 ||
      [...this.pending.values()].some((item) => item.request.method !== "plugin.ping")
    );
  }
  private clock(now: number): void {
    if (!timestamp(now) || now < this.now) refuse("nonmonotonic model clock");
    this.now = now;
  }
  private allocation(key: string): string {
    return `${this.instance.instanceId}:${key}`;
  }
  private openPeer(id: string, reservedBytes = 0): void {
    if (this.peers.has(id) || this.settledPeers.has(id)) refuse("duplicate peer request");
    const key = this.allocation(`peer:${id}`);
    this.ledger.allocate(
      this.instance.instanceId,
      key,
      "protocol",
      new TextEncoder().encode(id).length,
      reservedBytes,
    );
    this.peers.set(id, key);
  }
  /** Nothing is left to close when the model was retired while the request was open. */
  private closePeer(id: string): void {
    const key = this.peers.get(id);
    if (key === undefined) return;
    this.peers.delete(id);
    this.settledPeers.add(id, true);
    this.ledger.releaseAllocation(this.instance.instanceId, key);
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
      this.openPeer(request.id);
      this.closePeer(request.id);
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
      this.openPeer(request.id);
      this.closePeer(request.id);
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
      this.settled.has(invocationId) ||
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
    const allocation = this.allocation(`invocation:${invocationId}`);
    this.ledger.allocate(
      this.instance.instanceId,
      allocation,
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
      this.ledger.releaseAllocation(this.instance.instanceId, allocation);
      throw cause;
    }
    this.ledger.reference(this.instance.instanceId);
    this.invocations.set(invocationId, {
      scope: structuredClone(scope),
      outputValid: validators.output,
      waiters: new Set([waiter]),
      allocation,
      cancelRequested: false,
    });
    return request;
  }
  attachWaiter(invocationId: string, scope: PluginHostScope, waiter: string): void {
    const invocation = this.invocations.get(invocationId);
    if (
      !invocation ||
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
    if (this.settled.has(invocationId)) refuse("invocation already terminal");
    const invocation = this.invocations.get(invocationId);
    if (!invocation || !same(invocation.scope, scope)) refuse("cancellation ownership mismatch");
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
  /** A refused send never reached the worker: the invocation ends failed and holds nothing. */
  withdraw(requestId: string): void {
    const pending = this.pending.get(requestId) ?? refuse("unknown outgoing request");
    if (pending.sent || pending.request.method !== "plugin.invoke")
      refuse("only an unsent invocation can be withdrawn");
    const { invocationId } = pending.request.params;
    if (!this.invocations.has(invocationId)) refuse("only an unsent invocation can be withdrawn");
    this.remove(requestId);
    this.terminal(invocationId, "failed");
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
    const request = this.enqueue(
      "plugin.ping",
      { instanceId: this.instance.instanceId, nonce },
      now + 5_000,
    );
    this.nonces.add(nonce, true);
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
        if (this.invocations.has(invocationId))
          this.terminal(invocationId, reason === "failed" ? "unknown" : "cancelled");
      }
    }
  }
  shutdown(reason: "drained" | "failed" | "revoked", now: number): PluginHostRequest {
    this.drain(reason, now);
    if (this.shutdownIssued) refuse("shutdown already issued");
    if (reason === "drained" && (this.invocations.size || this.initializationWaiters.size))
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
  private terminal(id: string, outcome: Settled): void {
    const invocation = this.invocations.get(id) ?? refuse("unknown or settled invocation");
    this.invocations.delete(id);
    this.settled.add(id, outcome);
    this.ledger.releaseAllocation(this.instance.instanceId, invocation.allocation);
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
          candidate.params.instanceId !== this.instance.instanceId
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
          // A cancellation can be acknowledged after the call itself was answered.
          if (pending.request.method === "plugin.invoke") {
            const invocation = this.invocations.get(invocationId) ?? refuse("unknown invocation");
            if (!("status" in result)) refuse("missing invocation status");
            if (result.status === "completed") {
              if (!("output" in result) || !invocation.outputValid(result.output))
                refuse("invalid handler output");
              this.terminal(invocationId, invocation.cancelRequested ? "unknown" : "completed");
            } else if (result.status === "cancelled" || result.status === "failed") {
              const effects = "effects" in result ? result.effects : "unknown";
              // Any other failure after an effect may have changed something: the model must not retry it.
              const outputLost = "outputLost" in result;
              const settled = effects === "none" || (outputLost && !invocation.cancelRequested);
              this.terminal(invocationId, settled ? result.status : "unknown");
            }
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
        (item) => item.cancelDeadline !== undefined && now >= item.cancelDeadline,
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
    for (const id of this.invocations.keys()) this.terminal(id, "unknown");
  }
  /** Known for a running call and the most recently settled ones. */
  outcome(invocationId: string): "pending" | Settled {
    if (this.invocations.has(invocationId)) return "pending";
    return this.settled.get(invocationId) ?? refuse("unknown invocation");
  }
  get diagnosticsDropped(): number {
    return this.droppedDiagnostics;
  }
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
      this.invocations.size
    )
      refuse("model retirement incomplete");
    const allocations = [...this.pending.values()]
      .map((item) => item.allocation)
      .concat(this.retainedIds, [...this.peers.values()]);
    if (this.pingTombstone) allocations.push(this.pingTombstone.allocation);
    if (!this.ledger.ownsOnlyAllocations(this.instance.instanceId, allocations))
      refuse("retained external allocations");
    for (const id of this.pending.keys()) this.remove(id);
    for (const id of this.peers.keys()) this.closePeer(id);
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
