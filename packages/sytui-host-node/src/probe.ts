import { CapabilityLedgerError, type CapabilityLedger } from "./capability.ts";
import {
  DEFAULT_LIFECYCLE_TIMEOUT_MS,
  MAX_LIFECYCLE_TIMEOUT_MS,
  ProbeBrokerError,
  activeSnapshot,
  brokerFailure,
  defaultLifecycleScheduler,
  deferredOperation,
  lifecycleTimeoutFailure,
  normalizeProbe,
  observeOperation,
  validateBoundedLimit,
  validateIdentifier,
  validateLease,
  validateResolution,
  validateUint64,
  type ActiveProbe,
  type LifecycleResult,
  type CapabilityProbe,
  type ObservedResult,
  type ProbeCompletion,
  type NormalizedProbe,
  type ProbeBrokerOptions,
  type ProbeBrokerSnapshot,
  type ProbeLeaseContext,
  type ProbeLifecycleScheduler,
  type ProbeLifecycleTimer,
  type ProbeParserLeaseController,
  type ProbeParserLeaseToken,
  type ProbeQuerySink,
  type ProbeReplyEnvelope,
  type ProbeReplyReceipt,
  type ProbeStartReceipt,
  type ProbeAdvanceReceipt,
  type ProbeResolution,
} from "./probe-contracts.ts";

export { ProbeBrokerError } from "./probe-contracts.ts";
export type {
  ActiveProbeSnapshot,
  CapabilityProbe,
  ProbeAdvanceOutcome,
  ProbeAdvanceReceipt,
  ProbeBrokerErrorCode,
  ProbeBrokerOptions,
  ProbeBrokerSnapshot,
  ProbeLeaseContext,
  ProbeLifecycleScheduler,
  ProbeLifecycleTimer,
  ProbeParserLeaseController,
  ProbeParserLeaseToken,
  ProbeQuerySink,
  ProbeReplyEnvelope,
  ProbeReplyOutcome,
  ProbeReplyReceipt,
  ProbeResolution,
  ProbeStartOutcome,
  ProbeStartReceipt,
  TerminalProbeQuery,
} from "./probe-contracts.ts";
export { MAX_PROBE_TIMEOUT_MS } from "./probe-contracts.ts";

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
