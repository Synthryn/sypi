import {
  isContractIdentifier,
  redactedCauseMetadata,
  type ContractCauseMetadata,
} from "@sytui/spec";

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
export const MAX_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_LIFECYCLE_TIMEOUT_MS = 250;
const MAX_LIFECYCLE_TIMEOUT_MS = 5_000;
const MAX_REPLIES = 64;
const MAX_QUERY_PARAMETERS = 32;
const MAX_QUERY_PARAMETER_LENGTH = 128;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const SENSITIVE_DIAGNOSTIC_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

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

export interface ProbeLifecycleTimer {
  readonly expired: Promise<void>;
  cancel(): void;
}

export interface ProbeLifecycleScheduler {
  schedule(timeoutMs: number): ProbeLifecycleTimer;
}

export interface ProbeBrokerOptions {
  readonly ledger: CapabilityLedger;
  readonly parserLeases: ProbeParserLeaseController;
  readonly querySink: ProbeQuerySink;
  readonly lifecycleTimeoutMs?: number;
  readonly lifecycleScheduler?: ProbeLifecycleScheduler;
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
  readonly cleanupPending: boolean;
  readonly cleanupState: "clean" | "failed" | "uncertain";
  readonly closed: boolean;
}

export type ProbeBrokerErrorCode =
  | "SYTUI_PROBE_CLOSED"
  | "SYTUI_PROBE_INVALID_DEFINITION"
  | "SYTUI_PROBE_INVALID_TIMESTAMP"
  | "SYTUI_PROBE_LEASE_FAILURE"
  | "SYTUI_PROBE_LIFECYCLE_TIMEOUT"
  | "SYTUI_PROBE_QUERY_FAILURE"
  | "SYTUI_PROBE_RESOLVER_FAILURE";

export class ProbeBrokerError extends Error {
  readonly code: ProbeBrokerErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
  readonly causeMetadata: ContractCauseMetadata | null;

  constructor(
    code: ProbeBrokerErrorCode,
    expected: string,
    received: string,
    remedy: string,
    causeMetadata: ContractCauseMetadata | null = null,
  ) {
    const safe = safeReceived(received);
    super(`${code}: ${safe}`);
    this.name = "ProbeBrokerError";
    this.code = code;
    this.expected = expected;
    this.received = safe;
    this.remedy = remedy;
    this.causeMetadata = causeMetadata;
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
  retiring: boolean;
  lateCleanupTracked: boolean;
  releaseStarted: boolean;
  releaseTimedOut: boolean;
  releaseOperation: Promise<ObservedResult<void>> | null;
  cleanupOperation: Promise<void> | null;
  readonly sendOperation: Promise<ObservedResult<void>>;
}

type ObservedResult<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

type LifecycleResult<Value> = ObservedResult<Value> | Readonly<{ readonly kind: "timed-out" }>;

interface DeferredOperation<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

export class ProbeBroker {
  readonly #ledger: CapabilityLedger;
  readonly #parserLeases: ProbeParserLeaseController;
  readonly #querySink: ProbeQuerySink;
  readonly #lifecycleTimeoutMs: number;
  readonly #lifecycleScheduler: ProbeLifecycleScheduler;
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
  #transitionTail: Promise<unknown> = Promise.resolve();
  #closeOperation: Promise<ProbeBrokerSnapshot> | null = null;
  #lateCleanup: Promise<void> | null = null;
  #cleanupState: "clean" | "failed" | "uncertain" = "clean";
  #terminalError: ProbeBrokerError | null = null;
  #closed = false;

  constructor(options: ProbeBrokerOptions) {
    this.#ledger = options.ledger;
    this.#parserLeases = options.parserLeases;
    this.#querySink = options.querySink;
    this.#lifecycleTimeoutMs = validateBoundedLimit(
      options.lifecycleTimeoutMs ?? DEFAULT_LIFECYCLE_TIMEOUT_MS,
      1,
      MAX_LIFECYCLE_TIMEOUT_MS,
      "lifecycle timeout",
    );
    this.#lifecycleScheduler = options.lifecycleScheduler ?? defaultLifecycleScheduler;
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
      cleanupPending: this.#lateCleanup !== null,
      cleanupState: this.#cleanupState,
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
    const acquireOperation = observeOperation(() => this.#parserLeases.acquire(context));
    const acquired = await this.awaitLifecycle(acquireOperation);
    if (acquired.kind === "timed-out") {
      const error = lifecycleTimeoutFailure("parser lease acquisition", this.#lifecycleTimeoutMs);
      this.failClosed(error);
      this.trackLateAcquire(acquireOperation);
      throw error;
    }
    if (acquired.kind === "rejected") {
      if (!this.isCurrentContext(context, lifecycleGeneration)) {
        return this.deferredReceipt(definition);
      }
      throw brokerFailure(
        "SYTUI_PROBE_LEASE_FAILURE",
        "an exclusive parser lease",
        "parser lease acquisition failed",
        "restore the parser lease boundary before starting another probe",
        acquired.cause,
      );
    }
    const lease = acquired.value;
    try {
      validateLease(lease, context);
    } catch (cause: unknown) {
      await this.releaseUnstartedLease(lease);
      if (!this.isCurrentContext(context, lifecycleGeneration)) {
        return this.deferredReceipt(definition);
      }
      throw cause;
    }
    if (!this.isCurrentContext(context, lifecycleGeneration)) {
      await this.releaseUnstartedLease(lease);
      return this.deferredReceipt(definition);
    }
    const sendOperation = deferredOperation<ObservedResult<void>>();
    const active: ActiveProbe = {
      definition,
      context,
      lease,
      lifecycleGeneration,
      startedAtMs: timestamp,
      deadlineMs: timestamp + definition.timeoutMs,
      replyCount: 0,
      phase: "sending",
      retiring: false,
      lateCleanupTracked: false,
      releaseStarted: false,
      releaseTimedOut: false,
      releaseOperation: null,
      cleanupOperation: null,
      sendOperation: sendOperation.promise,
    };
    this.#active = active;
    const observedSend = observeOperation(() => this.#querySink.send(definition.query, context));
    void observedSend.then((result) => sendOperation.resolve(result));
    const sent = await this.awaitLifecycle(sendOperation.promise);
    if (sent.kind === "timed-out") {
      const error = lifecycleTimeoutFailure("probe query submission", this.#lifecycleTimeoutMs);
      this.failClosed(error);
      this.abandonActive(active);
      throw error;
    }
    if (sent.kind === "rejected") {
      const current = this.isCurrent(active);
      await this.retire(active);
      if (!current) return this.deferredReceipt(definition);
      throw brokerFailure(
        "SYTUI_PROBE_QUERY_FAILURE",
        "a successful typed probe query submission",
        "probe query submission failed",
        "keep controls inside the encoder and restore the typed query sink",
        sent.cause,
      );
    }
    if (this.#active !== active || !this.isCurrent(active)) {
      await this.retire(active);
      return this.deferredReceipt(definition);
    }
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
    if (active.phase === "sending") {
      return this.quarantine("no-active-probe", active.definition.feature);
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
    if (active.phase === "sending") {
      return Object.freeze({ outcome: "pending", feature: active.definition.feature, state: null });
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
    this.#transitionTail = transition;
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
    this.#transitionTail = transition;
    await transition;
    return this.snapshot;
  }

  close(): Promise<ProbeBrokerSnapshot> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    if (this.#terminalError !== null) return Promise.reject(this.#terminalError);
    if (this.#closed) return Promise.resolve(this.snapshot);
    this.#closed = true;
    this.invalidateLifecycle();
    const operation = this.finishClose();
    this.#closeOperation = operation;
    this.#transitionTail = operation;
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
    const operation = this.retire(active);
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

  private retire(active: ActiveProbe): Promise<void> {
    if (active.cleanupOperation !== null) return active.cleanupOperation;
    active.retiring = true;
    if (this.#active === active) this.#active = null;
    const operation = this.finishRetire(active);
    active.cleanupOperation = operation;
    return operation;
  }

  private async finishRetire(active: ActiveProbe): Promise<void> {
    const sent = await this.awaitLifecycle(active.sendOperation);
    if (sent.kind === "timed-out") {
      const error = lifecycleTimeoutFailure("probe query submission", this.#lifecycleTimeoutMs);
      this.failClosed(error);
      this.trackActiveLateCleanup(active);
      throw error;
    }
    await this.release(active);
  }

  private abandonActive(active: ActiveProbe): void {
    active.retiring = true;
    if (this.#active === active) this.#active = null;
    this.trackActiveLateCleanup(active);
  }

  private trackActiveLateCleanup(active: ActiveProbe): void {
    if (active.lateCleanupTracked) return;
    active.lateCleanupTracked = true;
    this.trackLateCleanup(this.finishLateRetire(active));
  }

  private async finishLateRetire(active: ActiveProbe): Promise<void> {
    await active.sendOperation;
    await this.finishLateRelease(this.beginRelease(active), active.releaseTimedOut);
  }

  private trackLateAcquire(acquireOperation: Promise<ObservedResult<ProbeParserLeaseToken>>): void {
    const cleanup = acquireOperation.then(async (acquired): Promise<void> => {
      if (acquired.kind === "rejected") return undefined;
      await this.releaseLateLease(acquired.value);
      return undefined;
    });
    this.trackLateCleanup(cleanup);
  }

  private async releaseLateLease(lease: ProbeParserLeaseToken): Promise<void> {
    if (typeof lease.release !== "function") {
      throw new ProbeBrokerError(
        "SYTUI_PROBE_LEASE_FAILURE",
        "a releasable exclusive parser lease",
        "parser lease has no release operation",
        "restore parser ownership before accepting more terminal input",
      );
    }
    const releaseOperation = observeOperation(() => lease.release());
    await this.finishLateRelease(releaseOperation, false);
  }

  private async finishLateRelease(
    releaseOperation: Promise<ObservedResult<void>>,
    releaseTimedOut: boolean,
  ): Promise<void> {
    if (releaseTimedOut) {
      await this.observeLateRelease(releaseOperation);
      return;
    }
    const released = await this.awaitLifecycle(releaseOperation);
    if (released.kind === "timed-out") {
      this.failClosed(lifecycleTimeoutFailure("parser lease release", this.#lifecycleTimeoutMs));
      await this.observeLateRelease(releaseOperation);
      return;
    }
    if (released.kind === "fulfilled") return;
    throw brokerFailure(
      "SYTUI_PROBE_LEASE_FAILURE",
      "a released exclusive parser lease",
      "parser lease release failed",
      "restore parser ownership before accepting more terminal input",
      released.cause,
    );
  }

  private async observeLateRelease(releaseOperation: Promise<ObservedResult<void>>): Promise<void> {
    const released = await releaseOperation;
    if (released.kind === "fulfilled") return;
    throw brokerFailure(
      "SYTUI_PROBE_LEASE_FAILURE",
      "a released exclusive parser lease",
      "parser lease release failed",
      "restore parser ownership before accepting more terminal input",
      released.cause,
    );
  }

  private trackLateCleanup(operation: Promise<void>): void {
    this.#lateCleanup = operation.then(
      () => {
        this.#lateCleanup = null;
        return undefined;
      },
      (cause: unknown) => {
        const error = this.normalizeLifecycleFailure(cause);
        this.#terminalError ??= error;
        this.#cleanupState = "failed";
        this.#lateCleanup = null;
        return undefined;
      },
    );
  }

  private beginRelease(active: ActiveProbe): Promise<ObservedResult<void>> {
    if (active.releaseOperation !== null) return active.releaseOperation;
    active.releaseStarted = true;
    const operation = observeOperation(() => active.lease.release());
    active.releaseOperation = operation;
    return operation;
  }

  private async awaitLifecycle<Value>(
    operation: Promise<ObservedResult<Value>>,
  ): Promise<LifecycleResult<Value>> {
    let timer: ProbeLifecycleTimer;
    try {
      timer = this.#lifecycleScheduler.schedule(this.#lifecycleTimeoutMs);
    } catch (cause: unknown) {
      return Object.freeze({ kind: "rejected", cause });
    }
    const deadline = observeOperation(() => timer.expired).then((result) =>
      result.kind === "fulfilled"
        ? (Object.freeze({ kind: "timed-out" }) as LifecycleResult<Value>)
        : result,
    );
    const result = await Promise.race([operation, deadline]);
    try {
      timer.cancel();
    } catch (cause: unknown) {
      return Object.freeze({ kind: "rejected", cause });
    }
    return result;
  }

  private normalizeLifecycleFailure(cause: unknown): ProbeBrokerError {
    if (cause instanceof ProbeBrokerError) return cause;
    return brokerFailure(
      "SYTUI_PROBE_LEASE_FAILURE",
      "a completed bounded probe lifecycle",
      "probe lifecycle cleanup failed",
      "restore parser ownership before accepting more terminal input",
      cause,
    );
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
      if (this.#terminalError !== null) throw this.#terminalError;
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
      if (this.#terminalError !== null) throw this.#terminalError;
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
      const drained = await this.awaitLifecycle(
        observeOperation(() => Promise.all(pending).then(() => undefined)),
      );
      if (drained.kind === "timed-out") {
        const error = lifecycleTimeoutFailure("probe lifecycle cleanup", this.#lifecycleTimeoutMs);
        this.failClosed(error);
        throw error;
      }
      if (drained.kind === "rejected") throw this.normalizeLifecycleFailure(drained.cause);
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
    const releaseOperation = observeOperation(() => lease.release());
    const released = await this.awaitLifecycle(releaseOperation);
    if (released.kind === "timed-out") {
      const error = lifecycleTimeoutFailure("parser lease release", this.#lifecycleTimeoutMs);
      this.failClosed(error);
      this.trackLateCleanup(this.observeLateRelease(releaseOperation));
      throw error;
    }
    if (released.kind === "rejected") {
      const error = brokerFailure(
        "SYTUI_PROBE_LEASE_FAILURE",
        "a released exclusive parser lease",
        "parser lease release failed",
        "restore parser ownership before accepting more terminal input",
        released.cause,
      );
      this.failClosed(error, "failed");
      throw error;
    }
  }

  private failClosed(
    error: ProbeBrokerError,
    cleanupState: "failed" | "uncertain" = "uncertain",
  ): void {
    this.#terminalError ??= error;
    this.#cleanupState = cleanupState;
    if (!this.#closed) {
      this.#closed = true;
      this.#lifecycleGeneration += 1;
    }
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
    const releaseOperation = this.beginRelease(active);
    const released = await this.awaitLifecycle(releaseOperation);
    if (released.kind === "timed-out") {
      const error = lifecycleTimeoutFailure("parser lease release", this.#lifecycleTimeoutMs);
      active.releaseTimedOut = true;
      this.failClosed(error);
      this.trackActiveLateCleanup(active);
      throw error;
    }
    if (released.kind === "rejected") {
      const error = brokerFailure(
        "SYTUI_PROBE_LEASE_FAILURE",
        "a released exclusive parser lease",
        "parser lease release failed",
        "restore parser ownership before accepting more terminal input",
        released.cause,
      );
      this.failClosed(error, "failed");
      throw error;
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
    if (this.#terminalError !== null) throw this.#terminalError;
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

function observeOperation<Value>(
  operation: () => Value | Promise<Value>,
): Promise<ObservedResult<Value>> {
  try {
    return Promise.resolve(operation()).then(
      (value) => Object.freeze({ kind: "fulfilled" as const, value }),
      (cause: unknown) => Object.freeze({ kind: "rejected" as const, cause }),
    );
  } catch (cause: unknown) {
    return Promise.resolve(Object.freeze({ kind: "rejected" as const, cause }));
  }
}

function deferredOperation<Value>(): DeferredOperation<Value> {
  let resolveOperation: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolveOperation = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (resolveOperation === undefined) throw new Error("missing deferred operation resolver");
      resolveOperation(value);
    },
  };
}

const defaultLifecycleScheduler: ProbeLifecycleScheduler = Object.freeze({
  schedule(timeoutMs: number): ProbeLifecycleTimer {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const expired = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    return Object.freeze({
      expired,
      cancel() {
        if (timer !== null) clearTimeout(timer);
        timer = null;
      },
    });
  },
});

function lifecycleTimeoutFailure(operation: string, timeoutMs: number): ProbeBrokerError {
  return new ProbeBrokerError(
    "SYTUI_PROBE_LIFECYCLE_TIMEOUT",
    `${operation} within ${timeoutMs}ms`,
    `${operation} exceeded its lifecycle deadline`,
    "restore the terminal boundary before starting another probe",
  );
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
      MAX_PROBE_TIMEOUT_MS,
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
  return new ProbeBrokerError("SYTUI_PROBE_INVALID_DEFINITION", expected, received, remedy);
}

function safeReceived(value: string): string {
  if (containsControl(value)) return "control-containing value";
  if (SENSITIVE_DIAGNOSTIC_PATTERN.test(value)) return "<redacted>";
  return /^[A-Za-z0-9@._:+/-]{1,128}$/u.test(value) ? value : `<string:${value.length}>`;
}

function brokerFailure(
  code: ProbeBrokerErrorCode,
  expected: string,
  received: string,
  remedy: string,
  cause: unknown,
): ProbeBrokerError {
  return new ProbeBrokerError(code, expected, received, remedy, redactedCauseMetadata(cause));
}
