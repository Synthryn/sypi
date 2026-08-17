import { isContractIdentifier } from "@sytui/spec";

import {
  CapabilityLedgerError,
  type CapabilityLedger,
  type CapabilityModeState,
  type CapabilityRecognition,
  type CapabilityState,
} from "./capability.ts";
import type { InputReplyEvent } from "./index.ts";

const DEFAULT_TIMEOUT_MS = 250;
const DEFAULT_MAX_REPLIES = 8;
const MAX_TIMEOUT_MS = 5_000;
const MAX_REPLIES = 64;
const MAX_QUERY_PARAMETERS = 32;
const MAX_QUERY_PARAMETER_LENGTH = 128;
const UINT64_MAX = 18_446_744_073_709_551_615n;

export interface TerminalProbeQuery {
  readonly family: string;
  readonly operation: string;
  readonly parameters?: readonly string[];
}

export interface ProbeResolution {
  readonly state: Extract<CapabilityState, "observed" | "unsupported">;
  readonly recognition?: CapabilityRecognition;
  readonly modeState?: CapabilityModeState;
  readonly immediatePeer?: string | null;
  readonly presentationObservation?: boolean;
}

export interface CapabilityProbe {
  readonly probeId: string;
  readonly feature: string;
  readonly query: TerminalProbeQuery;
  readonly timeoutMs?: number;
  readonly maxReplies?: number;
  readonly resolve: (reply: InputReplyEvent) => ProbeResolution | null;
}

export interface ProbeLeaseContext {
  readonly leaseId: string;
  readonly probeId: string;
  readonly feature: string;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}

export interface ProbeParserLeaseToken extends ProbeLeaseContext {
  release(): void | Promise<void>;
}

export interface ProbeParserLeaseController {
  acquire(context: ProbeLeaseContext): ProbeParserLeaseToken | Promise<ProbeParserLeaseToken>;
}

export interface ProbeQuerySink {
  send(query: TerminalProbeQuery, context: ProbeLeaseContext): void | Promise<void>;
}

export interface ProbeBrokerOptions {
  readonly ledger: CapabilityLedger;
  readonly parserLeases: ProbeParserLeaseController;
  readonly querySink: ProbeQuerySink;
}

export interface ProbeReplyEnvelope {
  readonly reply: InputReplyEvent;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly leaseId: string;
  readonly atMs: number;
}

export type ProbeStartOutcome = "busy" | "deferred" | "started";
export type ProbeReplyOutcome = "quarantined" | "resolved" | "unmatched";
export type ProbeAdvanceOutcome = "idle" | "pending" | "timed-out";

export interface ProbeStartReceipt {
  readonly outcome: ProbeStartOutcome;
  readonly probeId: string;
  readonly leaseId: string | null;
  readonly routeGeneration: string;
  readonly epoch: string;
}

export interface ProbeReplyReceipt {
  readonly outcome: ProbeReplyOutcome;
  readonly reason:
    | "current"
    | "no-active-probe"
    | "reply-limit"
    | "stale-epoch"
    | "stale-lease"
    | "stale-route";
  readonly feature: string | null;
  readonly state: CapabilityState | null;
}

export interface ProbeAdvanceReceipt {
  readonly outcome: ProbeAdvanceOutcome;
  readonly feature: string | null;
  readonly state: CapabilityState | null;
}

export interface ActiveProbeSnapshot {
  readonly probeId: string;
  readonly feature: string;
  readonly leaseId: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly startedAtMs: number;
  readonly deadlineMs: number;
  readonly replyCount: number;
  readonly maxReplies: number;
  readonly phase: "sending" | "waiting";
}

export interface ProbeBrokerSnapshot {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly firstUsableFrame: boolean;
  readonly active: ActiveProbeSnapshot | null;
  readonly quarantinedReplies: number;
  readonly closed: boolean;
}

export type ProbeBrokerErrorCode =
  | "SYTUI_PROBE_CLOSED"
  | "SYTUI_PROBE_INVALID_DEFINITION"
  | "SYTUI_PROBE_INVALID_TIMESTAMP"
  | "SYTUI_PROBE_LEASE_FAILURE"
  | "SYTUI_PROBE_QUERY_FAILURE"
  | "SYTUI_PROBE_RESOLVER_FAILURE";

export class ProbeBrokerError extends Error {
  readonly code: ProbeBrokerErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: ProbeBrokerErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "ProbeBrokerError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

interface NormalizedProbe {
  readonly probeId: string;
  readonly feature: string;
  readonly query: TerminalProbeQuery;
  readonly timeoutMs: number;
  readonly maxReplies: number;
  readonly resolve: CapabilityProbe["resolve"];
}

interface ProbeCompletion {
  readonly state: CapabilityState;
  readonly recognition?: CapabilityRecognition;
  readonly modeState?: CapabilityModeState;
  readonly immediatePeer?: string | null;
  readonly presentationObservation?: boolean;
}

interface ActiveProbe {
  readonly definition: NormalizedProbe;
  readonly context: ProbeLeaseContext;
  readonly lease: ProbeParserLeaseToken;
  readonly lifecycleGeneration: number;
  readonly startedAtMs: number;
  readonly deadlineMs: number;
  replyCount: number;
  phase: "sending" | "waiting";
  released: boolean;
}

export class ProbeBroker {
  readonly #ledger: CapabilityLedger;
  readonly #parserLeases: ProbeParserLeaseController;
  readonly #querySink: ProbeQuerySink;
  #active: ActiveProbe | null = null;
  #firstUsableFrame = false;
  #quarantinedReplies = 0;
  #lastAtMs = 0;
  #leaseSequence = 0;
  #lifecycleGeneration = 0;
  #starting = false;
  #settling = false;
  #transitioning = 0;
  #pendingStart: Promise<unknown> | null = null;
  #pendingSettlement: Promise<unknown> | null = null;
  #transitionTail: Promise<void> = Promise.resolve();
  #closeOperation: Promise<ProbeBrokerSnapshot> | null = null;
  #closed = false;

  constructor(options: ProbeBrokerOptions) {
    this.#ledger = options.ledger;
    this.#parserLeases = options.parserLeases;
    this.#querySink = options.querySink;
  }

  get snapshot(): ProbeBrokerSnapshot {
    const ledger = this.#ledger.snapshot;
    return Object.freeze({
      route: ledger.route,
      routeGeneration: ledger.routeGeneration,
      epoch: ledger.epoch,
      firstUsableFrame: this.#firstUsableFrame,
      active: this.#active === null ? null : activeSnapshot(this.#active),
      quarantinedReplies: this.#quarantinedReplies,
      closed: this.#closed,
    });
  }

  markFirstUsableFrame(routeGeneration: string): "quarantined" | "ready" {
    this.assertOpen();
    const generation = validateUint64(routeGeneration, "route generation");
    if (generation !== this.#ledger.snapshot.routeGeneration) {
      this.#quarantinedReplies += 1;
      return "quarantined";
    }
    this.#firstUsableFrame = true;
    return "ready";
  }

  async start(probe: CapabilityProbe, atMs: number): Promise<ProbeStartReceipt> {
    this.assertOpen();
    const definition = normalizeProbe(probe);
    const timestamp = this.prepareTimestamp(atMs);
    const ledger = this.#ledger.snapshot;
    if (!this.#firstUsableFrame) {
      return Object.freeze({
        outcome: "deferred",
        probeId: definition.probeId,
        leaseId: null,
        routeGeneration: ledger.routeGeneration,
        epoch: ledger.epoch,
      });
    }
    if (this.#active !== null || this.#starting || this.#settling || this.#transitioning > 0) {
      return Object.freeze({
        outcome: "busy",
        probeId: definition.probeId,
        leaseId: null,
        routeGeneration: ledger.routeGeneration,
        epoch: ledger.epoch,
      });
    }
    const lifecycleGeneration = this.#lifecycleGeneration;
    this.#starting = true;
    const operation = this.startOperation(definition, timestamp, ledger, lifecycleGeneration);
    this.#pendingStart = operation;
    try {
      return await operation;
    } finally {
      if (this.#pendingStart === operation) this.#pendingStart = null;
      this.#starting = false;
    }
  }

  private async startOperation(
    definition: NormalizedProbe,
    timestamp: number,
    ledger: ReturnType<CapabilityLedger["beginEpoch"]>,
    lifecycleGeneration: number,
  ): Promise<ProbeStartReceipt> {
    const context = this.nextContext(definition, ledger);
    let lease: ProbeParserLeaseToken;
    try {
      lease = await this.#parserLeases.acquire(context);
    } catch (cause: unknown) {
      if (!this.isCurrentContext(context, lifecycleGeneration)) {
        return this.deferredReceipt(definition);
      }
      throw brokerFailure(
        "SYTUI_PROBE_LEASE_FAILURE",
        "an exclusive parser lease",
        "parser lease acquisition failed",
        "restore the parser lease boundary before starting another probe",
        cause,
      );
    }
    try {
      validateLease(lease, context);
    } catch (cause: unknown) {
      try {
        await releaseLeaseAfterFailure(lease);
      } catch (releaseCause: unknown) {
        this.failClosed();
        throw releaseCause;
      }
      if (!this.isCurrentContext(context, lifecycleGeneration)) {
        return this.deferredReceipt(definition);
      }
      throw cause;
    }
    if (!this.isCurrentContext(context, lifecycleGeneration)) {
      await this.releaseUnstartedLease(lease);
      return this.deferredReceipt(definition);
    }
    const active: ActiveProbe = {
      definition,
      context,
      lease,
      lifecycleGeneration,
      startedAtMs: timestamp,
      deadlineMs: timestamp + definition.timeoutMs,
      replyCount: 0,
      phase: "sending",
      released: false,
    };
    this.#active = active;
    try {
      await this.#querySink.send(definition.query, context);
    } catch (cause: unknown) {
      const current = this.isCurrent(active);
      if (this.#active === active) this.#active = null;
      await this.release(active);
      if (!current) return this.deferredReceipt(definition);
      throw brokerFailure(
        "SYTUI_PROBE_QUERY_FAILURE",
        "a successful typed probe query submission",
        "probe query submission failed",
        "keep controls inside the encoder and restore the typed query sink",
        cause,
      );
    }
    if (this.#active !== active || !this.isCurrent(active)) return this.deferredReceipt(definition);
    active.phase = "waiting";
    return Object.freeze({
      outcome: "started",
      probeId: definition.probeId,
      leaseId: context.leaseId,
      routeGeneration: context.routeGeneration,
      epoch: context.epoch,
    });
  }

  async handleReply(envelope: ProbeReplyEnvelope): Promise<ProbeReplyReceipt> {
    this.assertOpen();
    const timestamp = this.prepareTimestamp(envelope.atMs);
    const generation = validateUint64(envelope.routeGeneration, "reply route generation");
    const epoch = validateUint64(envelope.epoch, "reply epoch");
    const leaseId = validateIdentifier(envelope.leaseId, "reply lease");
    const ledger = this.#ledger.snapshot;
    if (
      generation !== ledger.routeGeneration ||
      envelope.reply.routeGeneration !== ledger.routeGeneration
    ) {
      return this.quarantine("stale-route", null);
    }
    if (epoch !== ledger.epoch) return this.quarantine("stale-epoch", null);
    const active = this.#active;
    if (active === null) return this.quarantine("no-active-probe", null);
    if (!this.isCurrent(active)) {
      return this.quarantine(this.staleReason(active), active.definition.feature);
    }
    if (leaseId !== active.context.leaseId) {
      return this.quarantine("stale-lease", active.definition.feature);
    }
    if (timestamp > active.deadlineMs) {
      const settled = await this.completeUnknown(active, timestamp);
      return this.quarantine(
        settled ? "no-active-probe" : this.staleReason(active),
        active.definition.feature,
      );
    }
    active.replyCount += 1;
    let resolution: ProbeResolution | null;
    try {
      resolution = active.definition.resolve(envelope.reply);
    } catch (cause: unknown) {
      await this.completeUnknown(active, timestamp);
      throw brokerFailure(
        "SYTUI_PROBE_RESOLVER_FAILURE",
        "a total normalized reply resolver",
        "probe reply resolver failed",
        "fix the resolver and retry in a fresh capability epoch",
        cause,
      );
    }
    if (resolution === null) {
      if (active.replyCount < active.definition.maxReplies) {
        return Object.freeze({
          outcome: "unmatched",
          reason: "current",
          feature: active.definition.feature,
          state: null,
        });
      }
      const settled = await this.completeUnknown(active, timestamp);
      this.#quarantinedReplies += 1;
      return Object.freeze({
        outcome: "quarantined",
        reason: settled ? "reply-limit" : this.staleReason(active),
        feature: active.definition.feature,
        state: "unknown",
      });
    }
    try {
      validateResolution(resolution);
    } catch (cause: unknown) {
      await this.discard(active);
      throw cause;
    }
    const settled = await this.settle(active, timestamp, resolution);
    if (!settled) {
      return this.quarantine(this.staleReason(active), active.definition.feature);
    }
    return Object.freeze({
      outcome: "resolved",
      reason: "current",
      feature: active.definition.feature,
      state: resolution.state,
    });
  }

  async advance(atMs: number): Promise<ProbeAdvanceReceipt> {
    this.assertOpen();
    const timestamp = this.prepareTimestamp(atMs);
    const active = this.#active;
    if (active === null) {
      return Object.freeze({ outcome: "idle", feature: null, state: null });
    }
    if (timestamp <= active.deadlineMs) {
      return Object.freeze({
        outcome: "pending",
        feature: active.definition.feature,
        state: null,
      });
    }
    await this.completeUnknown(active, timestamp);
    return Object.freeze({
      outcome: "timed-out",
      feature: active.definition.feature,
      state: "unknown",
    });
  }

  async beginRoute(
    route: string,
    routeGeneration: string,
    epoch: string,
    atMs: number,
  ): Promise<ProbeBrokerSnapshot> {
    this.assertOpen();
    const nextRoute = validateIdentifier(route, "route");
    const nextRouteGeneration = validateUint64(routeGeneration, "route generation");
    const nextEpoch = validateUint64(epoch, "capability epoch");
    this.prepareTimestamp(atMs);
    const lifecycleGeneration = this.invalidateLifecycle();
    const transition = this.finishTransition(lifecycleGeneration, () => {
      this.#ledger.beginRoute(nextRoute, nextRouteGeneration, nextEpoch);
      this.#firstUsableFrame = false;
    });
    this.#transitionTail = transition.then(
      () => undefined,
      () => undefined,
    );
    await transition;
    return this.snapshot;
  }

  async beginEpoch(epoch: string, atMs: number): Promise<ProbeBrokerSnapshot> {
    this.assertOpen();
    const nextEpoch = validateUint64(epoch, "capability epoch");
    this.prepareTimestamp(atMs);
    const lifecycleGeneration = this.invalidateLifecycle();
    const transition = this.finishTransition(lifecycleGeneration, () => {
      this.#ledger.beginEpoch(nextEpoch);
    });
    this.#transitionTail = transition.then(
      () => undefined,
      () => undefined,
    );
    await transition;
    return this.snapshot;
  }

  close(): Promise<ProbeBrokerSnapshot> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    if (this.#closed) return Promise.resolve(this.snapshot);
    this.#closed = true;
    this.invalidateLifecycle();
    const operation = this.finishClose();
    this.#closeOperation = operation;
    return operation;
  }

  private nextContext(
    definition: NormalizedProbe,
    ledger: ReturnType<CapabilityLedger["beginEpoch"]>,
  ): ProbeLeaseContext {
    this.#leaseSequence += 1;
    return Object.freeze({
      leaseId: validateIdentifier(
        `probe:${ledger.routeGeneration}:${ledger.epoch}:${this.#leaseSequence}`,
        "probe lease",
      ),
      probeId: definition.probeId,
      feature: definition.feature,
      route: ledger.route,
      routeGeneration: ledger.routeGeneration,
      epoch: ledger.epoch,
    });
  }

  private async complete(
    active: ActiveProbe,
    atMs: number,
    resolution: ProbeCompletion,
  ): Promise<boolean> {
    await this.release(active);
    if (!this.isCurrent(active)) return false;
    if (resolution.state === "unknown") return true;

    let accepted: boolean;
    try {
      const observation = this.#ledger.observe({
        feature: active.definition.feature,
        state: resolution.state,
        route: active.context.route,
        routeGeneration: active.context.routeGeneration,
        epoch: active.context.epoch,
        source: "probe-reply",
        observedAt: `${atMs}`,
        recognition: resolution.recognition ?? "confirmed",
        modeState: resolution.modeState,
        immediatePeer: resolution.immediatePeer,
        presentationObservation: resolution.presentationObservation,
      });
      accepted = observation.outcome === "accepted";
    } catch (cause: unknown) {
      if (cause instanceof ProbeBrokerError) throw cause;
      if (cause instanceof CapabilityLedgerError) {
        throw brokerFailure(
          "SYTUI_PROBE_RESOLVER_FAILURE",
          "valid bounded capability evidence",
          "capability ledger rejected probe evidence",
          "correct the probe definition and retry in a fresh epoch",
          cause,
        );
      }
      throw cause;
    }
    return accepted;
  }

  private async completeUnknown(active: ActiveProbe, atMs: number): Promise<boolean> {
    return this.settle(active, atMs, { state: "unknown", recognition: "unknown" });
  }

  private async settle(
    active: ActiveProbe,
    atMs: number,
    resolution: ProbeCompletion,
  ): Promise<boolean> {
    if (this.#active !== active) return false;
    this.#active = null;
    const operation = this.complete(active, atMs, resolution);
    this.#pendingSettlement = operation;
    this.#settling = true;
    try {
      return await operation;
    } finally {
      if (this.#pendingSettlement === operation) this.#pendingSettlement = null;
      this.#settling = false;
    }
  }

  private async discard(active: ActiveProbe): Promise<boolean> {
    if (this.#active !== active) return false;
    this.#active = null;
    const operation = this.release(active);
    this.#pendingSettlement = operation;
    this.#settling = true;
    try {
      await operation;
      return true;
    } finally {
      if (this.#pendingSettlement === operation) this.#pendingSettlement = null;
      this.#settling = false;
    }
  }

  private deferredReceipt(definition: NormalizedProbe): ProbeStartReceipt {
    const ledger = this.#ledger.snapshot;
    return Object.freeze({
      outcome: "deferred",
      probeId: definition.probeId,
      leaseId: null,
      routeGeneration: ledger.routeGeneration,
      epoch: ledger.epoch,
    });
  }

  private invalidateLifecycle(): number {
    this.#lifecycleGeneration += 1;
    this.#transitioning += 1;
    return this.#lifecycleGeneration;
  }

  private async finishTransition(lifecycleGeneration: number, apply: () => void): Promise<void> {
    const previous = this.#transitionTail;
    try {
      await previous;
      await this.drainLifecycle();
      if (this.#closed || lifecycleGeneration !== this.#lifecycleGeneration) return;
      apply();
    } finally {
      this.#transitioning -= 1;
    }
  }

  private async finishClose(): Promise<ProbeBrokerSnapshot> {
    const previous = this.#transitionTail;
    try {
      await previous;
      await this.drainLifecycle();
      return this.snapshot;
    } finally {
      this.#transitioning -= 1;
    }
  }

  private async drainLifecycle(): Promise<void> {
    while (true) {
      const active = this.#active;
      if (active !== null) {
        await this.discard(active);
        continue;
      }
      const pendingStart = this.#pendingStart;
      const pendingSettlement = this.#pendingSettlement;
      if (pendingStart === null && pendingSettlement === null) return;
      const pending: Promise<unknown>[] = [];
      if (pendingStart !== null) pending.push(pendingStart);
      if (pendingSettlement !== null) pending.push(pendingSettlement);
      await Promise.all(pending);
    }
  }

  private isCurrent(active: ActiveProbe): boolean {
    return this.isCurrentContext(active.context, active.lifecycleGeneration);
  }

  private isCurrentContext(context: ProbeLeaseContext, lifecycleGeneration: number): boolean {
    const ledger = this.#ledger.snapshot;
    return (
      !this.#closed &&
      lifecycleGeneration === this.#lifecycleGeneration &&
      ledger.route === context.route &&
      ledger.routeGeneration === context.routeGeneration &&
      ledger.epoch === context.epoch
    );
  }

  private async releaseUnstartedLease(lease: ProbeParserLeaseToken): Promise<void> {
    try {
      await releaseLeaseAfterFailure(lease);
    } catch (cause: unknown) {
      this.failClosed();
      throw cause;
    }
  }

  private failClosed(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#lifecycleGeneration += 1;
  }

  private staleReason(active: ActiveProbe): "stale-epoch" | "stale-route" {
    const ledger = this.#ledger.snapshot;
    if (
      ledger.route !== active.context.route ||
      ledger.routeGeneration !== active.context.routeGeneration
    ) {
      return "stale-route";
    }
    return "stale-epoch";
  }

  private async release(active: ActiveProbe): Promise<void> {
    if (active.released) return;
    active.released = true;
    try {
      await active.lease.release();
    } catch (cause: unknown) {
      this.failClosed();
      throw brokerFailure(
        "SYTUI_PROBE_LEASE_FAILURE",
        "a released exclusive parser lease",
        "parser lease release failed",
        "restore parser ownership before accepting more terminal input",
        cause,
      );
    }
  }

  private quarantine(
    reason: Exclude<ProbeReplyReceipt["reason"], "current" | "reply-limit">,
    feature: string | null,
  ): ProbeReplyReceipt {
    this.#quarantinedReplies += 1;
    return Object.freeze({ outcome: "quarantined", reason, feature, state: null });
  }

  private prepareTimestamp(atMs: number): number {
    if (!Number.isSafeInteger(atMs) || atMs < this.#lastAtMs || atMs < 0) {
      throw new ProbeBrokerError(
        "SYTUI_PROBE_INVALID_TIMESTAMP",
        `a safe monotonic timestamp at or after ${this.#lastAtMs}`,
        `${atMs}`,
        "provide an injected monotonic timestamp",
      );
    }
    this.#lastAtMs = atMs;
    return atMs;
  }

  private assertOpen(): void {
    if (!this.#closed) return;
    throw new ProbeBrokerError(
      "SYTUI_PROBE_CLOSED",
      "an open probe broker",
      "closed probe broker",
      "create a new broker for the next terminal session",
    );
  }
}

function activeSnapshot(active: ActiveProbe): ActiveProbeSnapshot {
  return Object.freeze({
    probeId: active.definition.probeId,
    feature: active.definition.feature,
    leaseId: active.context.leaseId,
    routeGeneration: active.context.routeGeneration,
    epoch: active.context.epoch,
    startedAtMs: active.startedAtMs,
    deadlineMs: active.deadlineMs,
    replyCount: active.replyCount,
    maxReplies: active.definition.maxReplies,
    phase: active.phase,
  });
}

function normalizeProbe(probe: CapabilityProbe): NormalizedProbe {
  if (typeof probe.resolve !== "function") {
    throw invalidDefinition("a normalized reply resolver", "missing resolver", "provide resolve");
  }
  const parameters = probe.query.parameters ?? [];
  if (parameters.length > MAX_QUERY_PARAMETERS) {
    throw invalidDefinition(
      `at most ${MAX_QUERY_PARAMETERS} semantic query parameters`,
      `${parameters.length} parameters`,
      "reduce the typed query parameter list",
    );
  }
  const normalizedParameters = parameters.map((parameter) => validateQueryParameter(parameter));
  return Object.freeze({
    probeId: validateIdentifier(probe.probeId, "probe"),
    feature: validateIdentifier(probe.feature, "feature"),
    query: Object.freeze({
      family: validateIdentifier(probe.query.family, "query family"),
      operation: validateIdentifier(probe.query.operation, "query operation"),
      parameters: Object.freeze(normalizedParameters),
    }),
    timeoutMs: validateBoundedLimit(
      probe.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      1,
      MAX_TIMEOUT_MS,
      "probe timeout",
    ),
    maxReplies: validateBoundedLimit(
      probe.maxReplies ?? DEFAULT_MAX_REPLIES,
      1,
      MAX_REPLIES,
      "probe reply limit",
    ),
    resolve: probe.resolve,
  });
}

function validateResolution(resolution: ProbeResolution): void {
  if (resolution.state !== "observed" && resolution.state !== "unsupported") {
    throw invalidDefinition(
      "an observed or unsupported probe resolution",
      "invalid probe state",
      "return a bounded capability resolution",
    );
  }
  if (
    resolution.immediatePeer !== undefined &&
    resolution.immediatePeer !== null &&
    !isContractIdentifier(resolution.immediatePeer)
  ) {
    throw invalidDefinition(
      "a bounded immediate peer identifier",
      "invalid immediate peer",
      "return a valid immediate peer identifier",
    );
  }
}

function validateLease(lease: ProbeParserLeaseToken, context: ProbeLeaseContext): void {
  if (
    lease.leaseId === context.leaseId &&
    lease.probeId === context.probeId &&
    lease.feature === context.feature &&
    lease.route === context.route &&
    lease.routeGeneration === context.routeGeneration &&
    lease.epoch === context.epoch &&
    typeof lease.release === "function"
  ) {
    return;
  }
  throw new ProbeBrokerError(
    "SYTUI_PROBE_LEASE_FAILURE",
    "an exact exclusive parser lease for the current route and epoch",
    "mismatched parser lease",
    "return the unchanged lease context from the parser lease controller",
  );
}

async function releaseLeaseAfterFailure(lease: ProbeParserLeaseToken): Promise<void> {
  try {
    await lease.release();
  } catch (cause: unknown) {
    throw brokerFailure(
      "SYTUI_PROBE_LEASE_FAILURE",
      "release after invalid lease acquisition",
      "invalid parser lease could not be released",
      "restore parser ownership before accepting terminal input",
      cause,
    );
  }
}

function validateIdentifier(value: string, label: string): string {
  if (isContractIdentifier(value)) return value;
  throw invalidDefinition(
    `a bounded ${label} identifier`,
    typeof value === "string" ? value : "invalid value",
    `provide a valid ${label} identifier`,
  );
}

function validateUint64(value: string, label: string): string {
  if (/^(0|[1-9]\d{0,19})$/u.test(value) && BigInt(value) <= UINT64_MAX) return value;
  throw invalidDefinition(
    `a canonical unsigned 64-bit ${label}`,
    typeof value === "string" ? value : "invalid value",
    `provide ${label} as canonical decimal text`,
  );
}

function validateBoundedLimit(
  value: number,
  minimum: number,
  maximum: number,
  label: string,
): number {
  if (Number.isSafeInteger(value) && value >= minimum && value <= maximum) return value;
  throw invalidDefinition(
    `${label} from ${minimum} through ${maximum}`,
    `${value}`,
    `configure a bounded ${label}`,
  );
}

function validateQueryParameter(value: string): string {
  if (
    typeof value === "string" &&
    value.length <= MAX_QUERY_PARAMETER_LENGTH &&
    !containsControl(value)
  ) {
    return value;
  }
  throw invalidDefinition(
    `a control-free query parameter up to ${MAX_QUERY_PARAMETER_LENGTH} characters`,
    "invalid query parameter",
    "keep terminal bytes inside the encoder and pass semantic query parameters",
  );
}

function containsControl(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) return true;
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;
  }
  return false;
}

function invalidDefinition(expected: string, received: string, remedy: string): ProbeBrokerError {
  return new ProbeBrokerError(
    "SYTUI_PROBE_INVALID_DEFINITION",
    expected,
    safeReceived(received),
    remedy,
  );
}

function safeReceived(value: string): string {
  if (containsControl(value)) return "control-containing value";
  return value;
}

function brokerFailure(
  code: ProbeBrokerErrorCode,
  expected: string,
  received: string,
  remedy: string,
  cause: unknown,
): ProbeBrokerError {
  const error = new ProbeBrokerError(code, expected, received, remedy);
  if (cause instanceof Error) error.cause = cause;
  return error;
}
