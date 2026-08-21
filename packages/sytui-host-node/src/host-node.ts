import { validateContractValue, type TerminalTransaction } from "@sytui/spec";

import type { CapabilityLedger } from "./capability.ts";
import type { InputParserEvent } from "./index.ts";
import type {
  PlatformAdapter,
  PlatformAdapterAccepted,
  PlatformRouteConfiguration,
} from "./platform-adapter.ts";
import { type ProbeBroker, type ProbeBrokerSnapshot } from "./probe.ts";
import {
  type SessionCloseReport,
  type SessionOutputReceipt,
  type TerminalSession,
  type TerminalSessionSnapshot,
} from "./session.ts";
import {
  NodeTerminalHostError,
  type NodeHostCloseReport,
  type NodeHostReadReceipt,
  type NodeHostTeardownIssue,
  type NodeHostTeardownScheduler,
  type NodeHostTeardownStage,
  type NodeHostTeardownStep,
  type NodeHostTeardownTimer,
  type NodeHostWriteReceipt,
  type NodeHostClock,
  type NodeTerminalHandle,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  type NodeTerminalHostOptions,
  type NodeTerminalHostSnapshot,
  type NodeTerminalHostState,
} from "./host-node-contracts.ts";
import {
  decodeBase64,
  hostRouteIsCurrent,
  parseProbeBrokerSnapshot,
  requireHandleCloseResult,
  requireHandleOpenResult,
  requireHandleReadResult,
  requireSessionCloseReport,
  requireTeardownTimer,
  sameCapabilitySnapshot,
  sameRouteEvidence,
  toHostError,
  unavailableReceipt,
  validateTeardownTimeout,
} from "./host-node-validation.ts";
import {
  closeOutcome,
  lateResultIssues,
  observeOperation,
  openValidationError,
  probeCloseIssues,
  sessionCloseIssues,
  stepOutcome,
  teardownIssue,
  type BoundedOperation,
  type ObservedOperation,
  type TeardownDeadline,
} from "./host-node-teardown.ts";

interface InputDeadline {
  readonly expired: Promise<void>;
  readonly cancel: () => void;
}

type ReadRace =
  | Readonly<{ readonly kind: "closed" }>
  | Readonly<{ readonly kind: "deadline" }>
  | Readonly<{
      readonly kind: "read";
      readonly result: ObservedOperation<NodeTerminalHandleReadResult>;
    }>;

export type {
  NodeHostClock,
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostTeardownIssue,
  NodeHostTeardownScheduler,
  NodeHostTeardownStage,
  NodeHostTeardownStep,
  NodeHostTeardownTimer,
  NodeHostWriteReceipt,
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalHandleReadResult,
  NodeTerminalHostErrorCode,
  NodeTerminalHostOptions,
  NodeTerminalHostSnapshot,
  NodeTerminalHostState,
} from "./host-node-contracts.ts";
export { NodeTerminalHostError } from "./host-node-contracts.ts";

export class NodeTerminalHost {
  readonly #adapter: PlatformAdapter;
  readonly #capabilities: CapabilityLedger;
  readonly #clock: NodeHostClock;
  readonly #handle: NodeTerminalHandle;
  readonly #probes: ProbeBroker;
  readonly #route: PlatformRouteConfiguration;
  readonly #session: TerminalSession;
  readonly #teardownScheduler: NodeHostTeardownScheduler;
  readonly #teardownTimeoutMs: number;
  readonly #lateTeardownIssues: NodeHostTeardownIssue[] = [];
  #activeHandleRead: Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null = null;
  #accepted: PlatformAdapterAccepted | null = null;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #eofReceipt: NodeHostReadReceipt | null = null;
  #handleCloseOperation: Promise<NodeTerminalHandleCloseResult> | null = null;
  #handleOpenAttempt: Promise<ObservedOperation<NodeTerminalHandleOpenResult>> | null = null;
  #handleOwnershipAttempted = false;
  #pendingHandleRead: Promise<ObservedOperation<NodeTerminalHandleReadResult>> | null = null;
  readonly #openCancellation: Promise<void>;
  #openCancellationResolve: (() => void) | null = null;
  #openOperation: Promise<NodeTerminalHostSnapshot> | null = null;
  readonly #readCancellation: Promise<void>;
  #readCancellationResolve: (() => void) | null = null;
  #readTail: Promise<void> = Promise.resolve();
  #sessionCloseOperation: Promise<SessionCloseReport> | null = null;
  #sessionOpenAttempt: Promise<ObservedOperation<TerminalSessionSnapshot>> | null = null;
  #state: NodeTerminalHostState = "new";
  #writeTail: Promise<void> = Promise.resolve();

  constructor(options: NodeTerminalHostOptions) {
    this.#adapter = options.adapter;
    this.#capabilities = options.capabilities;
    this.#clock = options.clock;
    this.#handle = options.handle;
    this.#probes = options.probes;
    this.#route = options.route;
    this.#session = options.session;
    this.#teardownScheduler = options.teardown.scheduler;
    this.#teardownTimeoutMs = validateTeardownTimeout(options.teardown.timeoutMs);
    this.#openCancellation = new Promise<void>((resolve) => {
      this.#openCancellationResolve = resolve;
    });
    this.#readCancellation = new Promise<void>((resolve) => {
      this.#readCancellationResolve = resolve;
    });
  }

  get snapshot(): NodeTerminalHostSnapshot {
    return Object.freeze({
      acceptedRoute: this.#accepted,
      capabilities: this.#capabilities.snapshot,
      lateTeardownIssues: Object.freeze([...this.#lateTeardownIssues]),
      probes: this.#probes.snapshot,
      session: this.#session.snapshot,
      state: this.#state,
    });
  }

  open(): Promise<NodeTerminalHostSnapshot> {
    if (this.#state === "active") return Promise.resolve(this.snapshot);
    if (this.#state === "opening" && this.#openOperation !== null) return this.#openOperation;
    if (this.#state !== "new") {
      return Promise.reject(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "a new or active host",
          this.#state,
          "create a new host after closing or resolving the failed route",
        ),
      );
    }
    let accepted: PlatformAdapterAccepted;
    try {
      accepted = this.validateBeforeOpen();
    } catch (cause: unknown) {
      return Promise.reject(openValidationError(cause));
    }
    this.#accepted = accepted;
    this.#state = "opening";
    const operation = Promise.resolve().then(() => this.finishOpen(accepted));
    this.#openOperation = operation;
    return operation;
  }

  async read(): Promise<NodeHostReadReceipt> {
    this.assertActive();
    const operation = this.#readTail.then(() => this.finishRead());
    this.#readTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  resize(columns: number, rows: number): readonly InputParserEvent[] {
    this.assertActive();
    return this.#session.resize(columns, rows, this.readClock());
  }

  async write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    const operation = this.#writeTail.then(() => this.finishWrite(transaction));
    this.#writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  close(): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#state = "closing";
    const cancelOpen = this.#openCancellationResolve;
    this.#openCancellationResolve = null;
    if (cancelOpen !== null) cancelOpen();
    const cancelReads = this.#readCancellationResolve;
    this.#readCancellationResolve = null;
    if (cancelReads !== null) cancelReads();
    const operation = Promise.resolve().then(() => this.finishClose());
    this.#closeOperation = operation;
    return operation;
  }

  private async finishOpen(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHostSnapshot> {
    try {
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      this.#handleOwnershipAttempted = true;
      const handleAttempt = observeOperation(() => this.#handle.open(accepted.open)).then(
        (result) => {
          if (result.kind === "rejected") return result;
          try {
            return Object.freeze({
              kind: "fulfilled" as const,
              value: requireHandleOpenResult(result.value),
            });
          } catch (cause: unknown) {
            return Object.freeze({ kind: "rejected" as const, cause });
          }
        },
      );
      this.#handleOpenAttempt = handleAttempt;
      const handleResult = await this.waitForOpenAttempt(handleAttempt);
      if (handleResult.kind === "rejected") throw handleResult.cause;
      const opened = handleResult.value;
      if (opened.outcome !== "opened") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_REFUSED",
          "an opened injected terminal handle",
          opened.reason,
          "correct the route configuration or inject an available terminal handle",
        );
      }
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      const sessionAttempt = observeOperation(() => this.#session.open());
      this.#sessionOpenAttempt = sessionAttempt;
      const sessionResult = await this.waitForOpenAttempt(sessionAttempt);
      if (sessionResult.kind === "rejected") throw sessionResult.cause;
      if (this.#state !== "opening") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_OPEN_FAILURE",
          "an opening host that has not begun teardown",
          this.#state,
          "await close and create a fresh terminal host",
        );
      }
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      const error = toHostError("open host", cause, "SYTUI_HOST_OPEN_FAILURE");
      if (this.#state === "opening") this.#state = "failed";
      await this.close();
      throw error;
    }
  }

  private async waitForOpenAttempt<Value>(
    attempt: Promise<ObservedOperation<Value>>,
  ): Promise<ObservedOperation<Value>> {
    const result = await Promise.race([
      attempt.then((value) => Object.freeze({ kind: "attempt" as const, value })),
      this.#openCancellation.then(() => Object.freeze({ kind: "cancelled" as const })),
    ]);
    if (result.kind === "cancelled") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_OPEN_FAILURE",
        "an opening host that has not begun teardown",
        "host close invalidated the pending open",
        "await close and create a fresh terminal host",
      );
    }
    return result.value;
  }

  private async finishRead(): Promise<NodeHostReadReceipt> {
    if (this.#eofReceipt !== null) return this.#eofReceipt;
    if (this.#state !== "active") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state,
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    const pending = this.#pendingHandleRead;
    this.#pendingHandleRead = null;
    const operation = pending ?? observeOperation(() => this.#handle.read());
    if (pending === null) {
      this.#activeHandleRead = operation;
      void operation.then(() => {
        if (this.#activeHandleRead === operation) this.#activeHandleRead = null;
        return undefined;
      });
    }
    const deadlineAtMs = this.#session.pendingInputDeadlineAtMs;
    let deadline: InputDeadline | null = null;
    if (deadlineAtMs !== null) {
      try {
        deadline = this.createInputDeadline(deadlineAtMs, this.readClock());
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("schedule parser deadline", cause));
      }
    }
    const races: Promise<ReadRace>[] = [
      operation.then((result) => Object.freeze({ kind: "read" as const, result })),
      this.#readCancellation.then(() => Object.freeze({ kind: "closed" as const })),
    ];
    if (deadline !== null) {
      races.push(deadline.expired.then(() => Object.freeze({ kind: "deadline" as const })));
    }
    const observed = await Promise.race(races);
    deadline?.cancel();
    if (observed.kind === "deadline") {
      this.#pendingHandleRead = operation;
      try {
        return Object.freeze({
          outcome: "events",
          events: this.#session.advanceInput(deadlineAtMs ?? this.readClock()),
          error: null,
        });
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("advance terminal input parser", cause));
      }
    }
    if (observed.kind === "closed") {
      this.trackLateRead(operation);
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state,
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    if (observed.result.kind === "rejected") {
      return unavailableReceipt(toHostError("read terminal input", observed.result.cause));
    }
    if (this.#state !== "active") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state,
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    try {
      const result = requireHandleReadResult(observed.result.value);
      const timestamp = this.readClock();
      if (result.outcome === "input") {
        const events = this.#session.feedInput(result.input, { atMs: timestamp });
        if (events.length === 0 && this.#session.pendingInputDeadlineAtMs !== null) {
          return this.readPendingInput();
        }
        return Object.freeze({
          outcome: "events",
          events,
          error: null,
        });
      }
      if (result.outcome === "resize") {
        return Object.freeze({
          outcome: "events",
          events: this.#session.resize(result.columns, result.rows, timestamp),
          error: null,
        });
      }
      if (result.outcome === "eof") {
        const receipt = Object.freeze({
          outcome: "eof" as const,
          events: this.#session.eof(timestamp),
          error: null,
        });
        this.#eofReceipt = receipt;
        return receipt;
      }
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private async readPendingInput(): Promise<NodeHostReadReceipt> {
    const pending = this.#pendingHandleRead;
    this.#pendingHandleRead = null;
    const operation = pending ?? observeOperation(() => this.#handle.read());
    if (pending === null) {
      this.#activeHandleRead = operation;
      void operation.then(() => {
        if (this.#activeHandleRead === operation) this.#activeHandleRead = null;
        return undefined;
      });
    }
    const deadlineAtMs = this.#session.pendingInputDeadlineAtMs;
    let deadline: InputDeadline | null = null;
    if (deadlineAtMs !== null) {
      try {
        deadline = this.createInputDeadline(deadlineAtMs, this.readClock());
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("schedule parser deadline", cause));
      }
    }
    const races: Promise<ReadRace>[] = [
      operation.then((result) => Object.freeze({ kind: "read" as const, result })),
      this.#readCancellation.then(() => Object.freeze({ kind: "closed" as const })),
    ];
    if (deadline !== null) {
      races.push(deadline.expired.then(() => Object.freeze({ kind: "deadline" as const })));
    }
    const observed = await Promise.race(races);
    deadline?.cancel();
    if (observed.kind === "deadline") {
      this.#pendingHandleRead = operation;
      try {
        return Object.freeze({
          outcome: "events",
          events: this.#session.advanceInput(deadlineAtMs ?? this.readClock()),
          error: null,
        });
      } catch (cause: unknown) {
        return unavailableReceipt(toHostError("advance terminal input parser", cause));
      }
    }
    if (observed.kind === "closed") {
      this.trackLateRead(operation);
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state,
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    if (observed.result.kind === "rejected") {
      return unavailableReceipt(toHostError("read terminal input", observed.result.cause));
    }
    if (this.#state !== "active") {
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_INVALID_STATE",
          "an active terminal host",
          this.#state,
          "discard the late read result and create a fresh route after close",
        ),
      );
    }
    try {
      const result = requireHandleReadResult(observed.result.value);
      const timestamp = this.readClock();
      if (result.outcome === "input") {
        const events = this.#session.feedInput(result.input, { atMs: timestamp });
        if (events.length === 0 && this.#session.pendingInputDeadlineAtMs !== null) {
          return this.readPendingInput();
        }
        return Object.freeze({ outcome: "events" as const, events, error: null });
      }
      if (result.outcome === "resize") {
        return Object.freeze({
          outcome: "events" as const,
          events: this.#session.resize(result.columns, result.rows, timestamp),
          error: null,
        });
      }
      if (result.outcome === "eof") {
        const receipt = Object.freeze({
          outcome: "eof" as const,
          events: this.#session.eof(timestamp),
          error: null,
        });
        this.#eofReceipt = receipt;
        return receipt;
      }
      return unavailableReceipt(
        new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_FAILURE",
          "an available injected terminal handle",
          result.reason,
          "repair or replace the injected terminal handle",
        ),
      );
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
  }

  private async finishWrite(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    this.assertTransaction(transaction);
    let session: SessionOutputReceipt;
    try {
      session = await this.#session.send({
        transactionId: transaction.transactionId,
        targetFrameId: transaction.targetFrameId,
        bytes: decodeBase64(transaction.encodedBase64),
        routeGeneration: transaction.routeEvidence.routeGeneration,
        completeFrame: transaction.baselineFrameId === null,
      });
    } catch (cause: unknown) {
      throw toHostError("write terminal transaction", cause);
    }
    if (session.outcome !== "completed") {
      return Object.freeze({ probeError: null, probeReadiness: "not-requested", session });
    }
    if (this.#state !== "active") {
      return Object.freeze({ probeError: null, probeReadiness: "not-requested", session });
    }
    try {
      const readiness = this.#probes.markFirstUsableFrame(
        transaction.routeEvidence.routeGeneration,
      );
      return Object.freeze({ probeError: null, probeReadiness: readiness, session });
    } catch (cause: unknown) {
      return Object.freeze({
        probeError: toHostError("mark first usable frame", cause),
        probeReadiness: "failed",
        session,
      });
    }
  }

  private async finishClose(): Promise<NodeHostCloseReport> {
    const steps: NodeHostTeardownStep[] = [];
    const issues: NodeHostTeardownIssue[] = [];
    const startedAtMs = this.tryReadClock(issues);
    const deadline = this.createTeardownDeadline();

    const probes = await this.runBounded("probes", () => this.#probes.close(), deadline);
    this.recordProbeStep(probes, steps, issues);

    const session = await this.runBounded("session", () => this.closeSession(), deadline);
    this.recordSessionStep(session, steps, issues);

    const accepted = this.#accepted;
    if (this.#handleOwnershipAttempted && accepted !== null) {
      const handle = await this.runBounded("handle", () => this.closeHandle(accepted), deadline);
      this.recordHandleStep(handle, steps, issues);
    } else {
      steps.push(Object.freeze({ stage: "handle", outcome: "skipped" }));
    }

    const cancellationError = deadline.cancel();
    if (cancellationError !== null) {
      issues.push(teardownIssue("session", "failed", cancellationError));
    }
    this.#state = "closed";
    const finishedAtMs = this.tryReadClock(issues);
    return Object.freeze({
      startedAtMs,
      finishedAtMs,
      steps: Object.freeze(steps),
      issues: Object.freeze(issues),
      outcome: closeOutcome(issues),
    });
  }

  private closeHandle(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHandleCloseResult> {
    if (this.#handleCloseOperation !== null) return this.#handleCloseOperation;
    const operation = Promise.resolve().then(async () => {
      const openAttempt = this.#handleOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await this.#handle.close(accepted.teardown);
      return requireHandleCloseResult(result);
    });
    this.#handleCloseOperation = operation;
    return operation;
  }

  private closeSession(): Promise<SessionCloseReport> {
    if (this.#sessionCloseOperation !== null) return this.#sessionCloseOperation;
    const operation = Promise.resolve().then(async () => {
      await this.#writeTail;
      const openAttempt = this.#sessionOpenAttempt;
      if (openAttempt !== null) await openAttempt;
      const result: unknown = await this.#session.close();
      return requireSessionCloseReport(result);
    });
    this.#sessionCloseOperation = operation;
    return operation;
  }

  private validateBeforeOpen(): PlatformAdapterAccepted {
    const validated = this.#adapter.validate(this.#route);
    if (validated.outcome === "refused") throw validated.error;
    const accepted = validated.value;
    const session = this.#session.snapshot;
    const capabilities = this.#capabilities.snapshot;
    const probes = this.#probes.snapshot;
    if (
      accepted.kind !== this.#adapter.kind ||
      accepted.kind !== this.#route.kind ||
      session.routeGeneration !== accepted.route.routeGeneration ||
      capabilities.route !== accepted.route.routeId ||
      capabilities.routeGeneration !== accepted.route.routeGeneration ||
      probes.route !== accepted.route.routeId ||
      probes.routeGeneration !== accepted.route.routeGeneration
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "matching session, capability, probe, and platform route values",
        "one or more host primitives target a different route",
        "construct every host primitive with the declared route ID and generation",
      );
    }
    return accepted;
  }

  private assertActive(): void {
    if (this.#state !== "active") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "an active terminal host",
        this.#state,
        "open the host before terminal I/O or create a fresh route after close",
      );
    }
  }

  private assertTransaction(transaction: TerminalTransaction): void {
    const validation = validateContractValue("TerminalTransaction", transaction);
    if (
      !validation.ok ||
      transaction.outcome !== "pending" ||
      transaction.writerState !== "idle" ||
      transaction.acceptedByteOffset !== 0 ||
      transaction.recoveryState !== "none"
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a fresh pending idle terminal transaction with no accepted bytes",
        "an invalid, active, or already-settled terminal transaction",
        "encode a fresh terminal transaction before writing it",
      );
    }
    const accepted = this.#accepted;
    const capabilities = this.#capabilities.snapshot;
    const session = this.#session.snapshot;
    const probes = this.#probes.snapshot;
    if (accepted === null || !hostRouteIsCurrent(accepted, session, capabilities, probes)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "matching current session, capability, probe, and platform route values",
        "one or more host primitives changed route",
        "close the stale route and construct a new host from current route evidence",
      );
    }
    if (!sameRouteEvidence(transaction.routeEvidence, accepted.route)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "the complete current platform route evidence",
        "stale or incomplete terminal transaction route evidence",
        "re-encode after the route or capability generation changes",
      );
    }
    if (!sameCapabilitySnapshot(transaction.capabilitySnapshot, capabilities.capabilities)) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "the complete current capability evidence snapshot",
        "stale or incomplete capability evidence",
        "re-encode after capability evidence changes",
      );
    }
    if (transaction.modeEpoch !== session.mode.epoch) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "the current terminal mode epoch",
        "a stale terminal mode epoch",
        "re-encode after terminal mode leases change",
      );
    }
    if (
      (session.recoveryState === "full-frame-required" && transaction.baselineFrameId !== null) ||
      (transaction.baselineFrameId !== null &&
        transaction.baselineFrameId !== session.baselineFrameId)
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a full frame or the current writer-accepted baseline",
        "a stale terminal transaction baseline",
        "rebuild from the current writer-accepted frame or submit a complete frame",
      );
    }
  }

  private async runBounded<Value>(
    stage: NodeHostTeardownStage,
    action: () => Value | Promise<Value>,
    deadline: TeardownDeadline,
  ): Promise<BoundedOperation<Value>> {
    const operation = observeOperation(action);
    const result = await Promise.race([operation, deadline.result]);
    if (result.kind === "fulfilled" || result.kind === "rejected") return result;
    this.trackLateOperation(stage, operation);
    if (result.kind === "deadline-failed") {
      return Object.freeze({ kind: "rejected", cause: result.cause });
    }
    return Object.freeze({ kind: "timed-out" });
  }

  private recordProbeStep(
    result: BoundedOperation<ProbeBrokerSnapshot>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const snapshot = parseProbeBrokerSnapshot(result.value);
      if (snapshot instanceof NodeTerminalHostError) {
        steps.push(Object.freeze({ stage: "probes", outcome: "failed" }));
        issues.push(teardownIssue("probes", "failed", snapshot));
        return;
      }
      const probeIssues = probeCloseIssues(snapshot, false);
      if (probeIssues.length === 0) {
        steps.push(Object.freeze({ stage: "probes", outcome: "completed" }));
        return;
      }
      const outcome = stepOutcome(probeIssues);
      steps.push(Object.freeze({ stage: "probes", outcome }));
      issues.push(...probeIssues);
      return;
    }
    this.recordRejectedOrTimedOut("probes", result, steps, issues);
  }

  private recordSessionStep(
    result: BoundedOperation<SessionCloseReport>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      const sessionIssues = sessionCloseIssues(result.value, false);
      const outcome = stepOutcome(sessionIssues);
      steps.push(Object.freeze({ stage: "session", outcome }));
      issues.push(...sessionIssues);
      return;
    }
    this.recordRejectedOrTimedOut("session", result, steps, issues);
  }

  private recordHandleStep(
    result: BoundedOperation<NodeTerminalHandleCloseResult>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      if (result.value.outcome === "closed" && this.#activeHandleRead === null) {
        steps.push(Object.freeze({ stage: "handle", outcome: "completed" }));
        return;
      }
      steps.push(Object.freeze({ stage: "handle", outcome: "uncertain" }));
      issues.push(
        teardownIssue(
          "handle",
          "uncertain",
          new NodeTerminalHostError(
            "SYTUI_HOST_TEARDOWN_UNCERTAIN",
            "a confirmed terminal handle close",
            "terminal handle close or active read cleanup was not confirmed",
            "discard the route and verify the declared platform teardown externally",
          ),
        ),
      );
      return;
    }
    this.recordRejectedOrTimedOut("handle", result, steps, issues);
  }

  private recordRejectedOrTimedOut<Value>(
    stage: NodeHostTeardownStage,
    result: Exclude<
      BoundedOperation<Value>,
      Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
    >,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "timed-out") {
      steps.push(Object.freeze({ stage, outcome: "uncertain" }));
      issues.push(
        teardownIssue(
          stage,
          "uncertain",
          new NodeTerminalHostError(
            "SYTUI_HOST_TEARDOWN_TIMEOUT",
            `a terminal ${stage} teardown within ${this.#teardownTimeoutMs}ms`,
            "teardown deadline elapsed",
            "discard the route and complete restoration before reopening it",
          ),
        ),
      );
      return;
    }
    steps.push(Object.freeze({ stage, outcome: "failed" }));
    issues.push(
      teardownIssue(
        stage,
        "failed",
        toHostError(`${stage} teardown`, result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
      ),
    );
  }

  private createTeardownDeadline(): TeardownDeadline {
    let timer: NodeHostTeardownTimer;
    try {
      const candidate: unknown = this.#teardownScheduler.schedule(this.#teardownTimeoutMs);
      timer = requireTeardownTimer(candidate);
    } catch (cause: unknown) {
      const error = toHostError("schedule teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
      return Object.freeze({
        result: Promise.resolve(Object.freeze({ kind: "deadline-failed" as const, cause: error })),
        cancel: () => null,
      });
    }
    const result = observeOperation(() => timer.expired).then((observed) =>
      observed.kind === "fulfilled"
        ? Object.freeze({ kind: "deadline-expired" as const })
        : Object.freeze({ kind: "deadline-failed" as const, cause: observed.cause }),
    );
    return Object.freeze({
      result,
      cancel: () => {
        try {
          timer.cancel();
          return null;
        } catch (cause: unknown) {
          return toHostError("cancel teardown deadline", cause, "SYTUI_HOST_TEARDOWN_FAILURE");
        }
      },
    });
  }

  private tryReadClock(issues: NodeHostTeardownIssue[]): number | null {
    try {
      return this.readClock();
    } catch (cause: unknown) {
      issues.push(
        teardownIssue(
          "session",
          "failed",
          toHostError("read teardown clock", cause, "SYTUI_HOST_CLOCK_INVALID"),
        ),
      );
      return null;
    }
  }

  private readClock(): number {
    const value = this.#clock.now();
    if (!Number.isFinite(value) || value < 0) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_CLOCK_INVALID",
        "a finite non-negative injected monotonic clock value",
        `${value}`,
        "inject a finite monotonic clock",
      );
    }
    return value;
  }

  private createInputDeadline(deadlineAtMs: number, now: number): InputDeadline {
    const timeoutMs = Math.max(0, deadlineAtMs - now);
    let timer: NodeHostTeardownTimer;
    try {
      timer = requireTeardownTimer(this.#teardownScheduler.schedule(timeoutMs));
    } catch {
      return Object.freeze({
        expired: Promise.resolve(),
        cancel: () => undefined,
      });
    }
    return Object.freeze({
      expired: timer.expired,
      cancel: () => {
        try {
          timer.cancel();
        } catch {
          return;
        }
      },
    });
  }

  private trackLateOperation<Value>(
    stage: NodeHostTeardownStage,
    operation: Promise<ObservedOperation<Value>>,
  ): void {
    void operation.then((result) => {
      if (result.kind === "rejected") {
        this.#lateTeardownIssues.push(
          teardownIssue(
            stage,
            "failed",
            toHostError(`${stage} teardown`, result.cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
          ),
        );
        return undefined;
      }
      this.#lateTeardownIssues.push(...lateResultIssues(stage, result.value));
      return undefined;
    });
  }

  private trackLateRead(operation: Promise<ObservedOperation<NodeTerminalHandleReadResult>>): void {
    void operation.then((result) => {
      const outcome = result.kind === "rejected" ? "failed" : "uncertain";
      this.#lateTeardownIssues.push(
        teardownIssue(
          "handle",
          outcome,
          new NodeTerminalHostError(
            outcome === "failed" ? "SYTUI_HOST_TEARDOWN_FAILURE" : "SYTUI_HOST_TEARDOWN_UNCERTAIN",
            "a terminal handle with no active read after close",
            "a terminal handle read settled after close",
            "discard the route and verify terminal input cleanup before reopening it",
          ),
        ),
      );
      return undefined;
    });
  }
}
