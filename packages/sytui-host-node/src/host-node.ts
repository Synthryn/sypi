import { validateContractValue, type TerminalTransaction } from "@sytui/spec";

import type { CapabilityLedger, CapabilityLedgerSnapshot } from "./capability.ts";
import type { InputParserEvent } from "./index.ts";
import {
  type PlatformAdapter,
  PlatformAdapterError,
  type PlatformAdapterAccepted,
  type PlatformOpenPlan,
  type PlatformRouteConfiguration,
  type PlatformTeardownPlan,
} from "./platform-adapter.ts";
import type { ProbeBroker, ProbeBrokerSnapshot } from "./probe.ts";
import {
  TerminalSessionError,
  type SessionCloseReport,
  type SessionOutputReceipt,
  type TerminalSession,
  type TerminalSessionSnapshot,
} from "./session.ts";

const MAX_TEARDOWN_TIMEOUT_MS = 5_000;

export type NodeTerminalHostState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface NodeHostClock {
  now(): number;
}

export interface NodeHostTeardownTimer {
  readonly expired: Promise<void>;
  cancel(): void;
}

export interface NodeHostTeardownScheduler {
  schedule(timeoutMs: number): NodeHostTeardownTimer;
}

export type NodeTerminalHandleOpenResult =
  | Readonly<{ readonly outcome: "opened" }>
  | Readonly<{ readonly outcome: "refused"; readonly reason: string }>;

export type NodeTerminalHandleReadResult =
  | Readonly<{ readonly outcome: "input"; readonly input: Uint8Array | string }>
  | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
  | Readonly<{ readonly outcome: "eof" }>
  | Readonly<{ readonly outcome: "unavailable"; readonly reason: string }>;

export type NodeTerminalHandleCloseResult =
  | Readonly<{ readonly outcome: "closed" }>
  | Readonly<{ readonly outcome: "uncertain"; readonly reason: string }>;

export interface NodeTerminalHandle {
  open(
    plan: PlatformOpenPlan,
  ): NodeTerminalHandleOpenResult | Promise<NodeTerminalHandleOpenResult>;
  read(): NodeTerminalHandleReadResult | Promise<NodeTerminalHandleReadResult>;
  close(
    plan: PlatformTeardownPlan,
  ): NodeTerminalHandleCloseResult | Promise<NodeTerminalHandleCloseResult>;
}

export interface NodeTerminalHostOptions {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly route: PlatformRouteConfiguration;
  readonly session: TerminalSession;
  readonly teardown: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
}

export type NodeTerminalHostErrorCode =
  | "SYTUI_HOST_CLOCK_INVALID"
  | "SYTUI_HOST_HANDLE_FAILURE"
  | "SYTUI_HOST_HANDLE_REFUSED"
  | "SYTUI_HOST_INVALID_STATE"
  | "SYTUI_HOST_OPEN_FAILURE"
  | "SYTUI_HOST_ROUTE_MISMATCH"
  | "SYTUI_HOST_TEARDOWN_FAILURE"
  | "SYTUI_HOST_TEARDOWN_TIMEOUT"
  | "SYTUI_HOST_TEARDOWN_UNCERTAIN"
  | "SYTUI_HOST_TRANSACTION_INVALID";

export class NodeTerminalHostError extends Error {
  readonly code: NodeTerminalHostErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: NodeTerminalHostErrorCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "NodeTerminalHostError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface NodeTerminalHostSnapshot {
  readonly acceptedRoute: PlatformAdapterAccepted | null;
  readonly capabilities: CapabilityLedgerSnapshot;
  readonly lateTeardownIssues: readonly NodeHostTeardownIssue[];
  readonly probes: ProbeBrokerSnapshot;
  readonly session: TerminalSessionSnapshot;
  readonly state: NodeTerminalHostState;
}

export interface NodeHostReadReceipt {
  readonly error: NodeTerminalHostError | null;
  readonly events: readonly InputParserEvent[];
  readonly outcome: "eof" | "events" | "unavailable";
}

export interface NodeHostWriteReceipt {
  readonly probeError: NodeTerminalHostError | null;
  readonly probeReadiness: "failed" | "not-requested" | "quarantined" | "ready";
  readonly session: SessionOutputReceipt;
}

export type NodeHostTeardownStage = "handle" | "probes" | "session";

export interface NodeHostTeardownIssue {
  readonly error: NodeTerminalHostError;
  readonly outcome: "failed" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostTeardownStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: NodeHostTeardownStage;
}

export interface NodeHostCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly NodeHostTeardownIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly NodeHostTeardownStep[];
}

type ObservedOperation<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

type BoundedOperation<Value> = ObservedOperation<Value> | Readonly<{ readonly kind: "timed-out" }>;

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
  #accepted: PlatformAdapterAccepted | null = null;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #handleOpened = false;
  #openOperation: Promise<NodeTerminalHostSnapshot> | null = null;
  #state: NodeTerminalHostState = "new";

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
    const operation = this.finishOpen(accepted);
    this.#openOperation = operation;
    return operation;
  }

  async read(): Promise<NodeHostReadReceipt> {
    this.assertActive();
    let result: NodeTerminalHandleReadResult;
    try {
      result = await this.#handle.read();
    } catch (cause: unknown) {
      return unavailableReceipt(toHostError("read terminal input", cause));
    }
    const timestamp = this.readClock();
    if (result.outcome === "input") {
      return Object.freeze({
        outcome: "events",
        events: this.#session.feedInput(result.input, { atMs: timestamp }),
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
      return Object.freeze({ outcome: "eof", events: this.#session.eof(timestamp), error: null });
    }
    return unavailableReceipt(
      new NodeTerminalHostError(
        "SYTUI_HOST_HANDLE_FAILURE",
        "an available injected terminal handle",
        boundedReason(result.reason),
        "repair or replace the injected terminal handle",
      ),
    );
  }

  resize(columns: number, rows: number): readonly InputParserEvent[] {
    this.assertActive();
    return this.#session.resize(columns, rows, this.readClock());
  }

  async write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    this.assertActive();
    this.assertTransaction(transaction);
    const session = await this.#session.send({
      transactionId: transaction.transactionId,
      targetFrameId: transaction.targetFrameId,
      bytes: decodeBase64(transaction.encodedBase64),
      routeGeneration: transaction.routeEvidence.routeGeneration,
      completeFrame: transaction.baselineFrameId === null,
    });
    if (session.outcome !== "completed") {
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

  close(): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    this.#state = "closing";
    const operation = this.finishClose();
    this.#closeOperation = operation;
    return operation;
  }

  private async finishOpen(accepted: PlatformAdapterAccepted): Promise<NodeTerminalHostSnapshot> {
    try {
      const opened = await this.#handle.open(accepted.open);
      if (opened.outcome !== "opened") {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_HANDLE_REFUSED",
          "an opened injected terminal handle",
          boundedReason(opened.reason),
          "correct the route configuration or inject an available terminal handle",
        );
      }
      this.#handleOpened = true;
      await this.#session.open();
      this.#state = "active";
      return this.snapshot;
    } catch (cause: unknown) {
      const error = toHostError("open host", cause, "SYTUI_HOST_OPEN_FAILURE");
      this.#state = "failed";
      if (this.#handleOpened || this.#session.snapshot.state !== "new") await this.close();
      throw error;
    }
  }

  private async finishClose(): Promise<NodeHostCloseReport> {
    const steps: NodeHostTeardownStep[] = [];
    const issues: NodeHostTeardownIssue[] = [];
    const startedAtMs = this.tryReadClock(issues);

    const probes = await this.runBounded("probes", () => this.#probes.close(), startedAtMs);
    this.recordProbeStep(probes, steps, issues);

    const session = await this.runBounded("session", () => this.#session.close(), startedAtMs);
    this.recordSessionStep(session, steps, issues);

    const accepted = this.#accepted;
    if (this.#handleOpened && accepted !== null) {
      const handle = await this.runBounded(
        "handle",
        () => this.#handle.close(accepted.teardown),
        startedAtMs,
      );
      this.recordHandleStep(handle, steps, issues);
    } else {
      steps.push(Object.freeze({ stage: "handle", outcome: "skipped" }));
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
    if (!validation.ok || transaction.outcome !== "pending") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a pending valid terminal transaction",
        "an invalid or already-settled terminal transaction",
        "encode a fresh terminal transaction before writing it",
      );
    }
    const accepted = this.#accepted;
    const capabilities = this.#capabilities.snapshot;
    if (
      accepted === null ||
      transaction.routeEvidence.routeId !== accepted.route.routeId ||
      transaction.routeEvidence.routeGeneration !== accepted.route.routeGeneration ||
      transaction.capabilitySnapshot.routeGeneration !== capabilities.routeGeneration
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_ROUTE_MISMATCH",
        "a transaction for the current platform route and capability generation",
        "a stale terminal transaction",
        "re-encode after the route or capability generation changes",
      );
    }
  }

  private async runBounded<Value>(
    stage: NodeHostTeardownStage,
    action: () => Value | Promise<Value>,
    startedAtMs: number | null,
  ): Promise<BoundedOperation<Value>> {
    const operation = observeOperation(action);
    const remainingMs = this.remainingTeardownBudget(startedAtMs);
    if (remainingMs instanceof NodeTerminalHostError) {
      this.trackLateOperation(stage, operation);
      return Object.freeze({ kind: "rejected", cause: remainingMs });
    }
    if (remainingMs <= 0) {
      this.trackLateOperation(stage, operation);
      return Object.freeze({ kind: "timed-out" });
    }
    let timer: NodeHostTeardownTimer;
    try {
      timer = this.#teardownScheduler.schedule(remainingMs);
    } catch (cause: unknown) {
      this.trackLateOperation(stage, operation);
      return Object.freeze({ kind: "rejected", cause });
    }
    const deadline = observeOperation(() => timer.expired).then((result) =>
      result.kind === "fulfilled"
        ? (Object.freeze({ kind: "timed-out" }) as BoundedOperation<Value>)
        : result,
    );
    const result = await Promise.race([operation, deadline]);
    try {
      timer.cancel();
    } catch (cause: unknown) {
      return Object.freeze({ kind: "rejected", cause });
    }
    if (result.kind === "timed-out") this.trackLateOperation(stage, operation);
    return result;
  }

  private recordProbeStep(
    result: BoundedOperation<ProbeBrokerSnapshot>,
    steps: NodeHostTeardownStep[],
    issues: NodeHostTeardownIssue[],
  ): void {
    if (result.kind === "fulfilled") {
      if (result.value.cleanupState === "clean") {
        steps.push(Object.freeze({ stage: "probes", outcome: "completed" }));
        return;
      }
      const outcome = result.value.cleanupState === "uncertain" ? "uncertain" : "failed";
      steps.push(Object.freeze({ stage: "probes", outcome }));
      issues.push(
        teardownIssue(
          "probes",
          outcome,
          new NodeTerminalHostError(
            outcome === "uncertain"
              ? "SYTUI_HOST_TEARDOWN_UNCERTAIN"
              : "SYTUI_HOST_TEARDOWN_FAILURE",
            "a clean probe broker teardown",
            result.value.cleanupState,
            "inspect the probe cleanup state before reopening the route",
          ),
        ),
      );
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
      const outcome = result.value.errors.length === 0 ? "completed" : "failed";
      steps.push(Object.freeze({ stage: "session", outcome }));
      for (const error of result.value.errors) {
        issues.push(
          teardownIssue(
            "session",
            "failed",
            new NodeTerminalHostError(
              "SYTUI_HOST_TEARDOWN_FAILURE",
              "successful terminal state restoration",
              error.code,
              error.remedy,
            ),
          ),
        );
      }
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
      if (result.value.outcome === "closed") {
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
            boundedReason(result.value.reason),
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
    issues.push(teardownIssue(stage, "failed", toHostError(`${stage} teardown`, result.cause)));
  }

  private remainingTeardownBudget(startedAtMs: number | null): number | NodeTerminalHostError {
    if (startedAtMs === null) {
      return new NodeTerminalHostError(
        "SYTUI_HOST_CLOCK_INVALID",
        "a finite injected monotonic clock value",
        "an invalid teardown start timestamp",
        "inject a finite monotonic clock",
      );
    }
    try {
      const elapsed = this.readClock() - startedAtMs;
      return Math.max(0, this.#teardownTimeoutMs - Math.max(0, elapsed));
    } catch (cause: unknown) {
      return toHostError("read teardown clock", cause, "SYTUI_HOST_CLOCK_INVALID");
    }
  }

  private tryReadClock(issues: NodeHostTeardownIssue[]): number | null {
    try {
      return this.readClock();
    } catch (cause: unknown) {
      issues.push(teardownIssue("session", "failed", toHostError("read teardown clock", cause)));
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

  private trackLateOperation<Value>(
    stage: NodeHostTeardownStage,
    operation: Promise<ObservedOperation<Value>>,
  ): void {
    void operation.then((result) => {
      if (result.kind === "rejected") {
        this.#lateTeardownIssues.push(
          teardownIssue(stage, "failed", toHostError(`${stage} teardown`, result.cause)),
        );
      }
      return undefined;
    });
  }
}

function validateTeardownTimeout(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_TEARDOWN_TIMEOUT_MS) {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_INVALID_STATE",
      `a positive safe teardown timeout at most ${MAX_TEARDOWN_TIMEOUT_MS}ms`,
      `${value}`,
      "configure a bounded public teardown timeout",
    );
  }
  return value;
}

function unavailableReceipt(error: NodeTerminalHostError): NodeHostReadReceipt {
  return Object.freeze({ outcome: "unavailable", events: Object.freeze([]), error });
}

function toHostError(
  operation: string,
  cause: unknown,
  code: NodeTerminalHostErrorCode = "SYTUI_HOST_HANDLE_FAILURE",
): NodeTerminalHostError {
  if (cause instanceof NodeTerminalHostError) return cause;
  if (cause instanceof TerminalSessionError) {
    return new NodeTerminalHostError(code, cause.expected, cause.code, cause.remedy);
  }
  if (cause instanceof PlatformAdapterError) {
    return new NodeTerminalHostError(code, cause.expected, cause.code, cause.remedy);
  }
  return new NodeTerminalHostError(
    code,
    `a successful ${operation}`,
    "the injected operation failed",
    "inspect the typed host boundary and create a fresh route",
  );
}

function boundedReason(value: string): string {
  return value.length > 0 && value.length <= 256 ? value : "an invalid injected handle reason";
}

function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

function teardownIssue(
  stage: NodeHostTeardownStage,
  outcome: NodeHostTeardownIssue["outcome"],
  error: NodeTerminalHostError,
): NodeHostTeardownIssue {
  return Object.freeze({ stage, outcome, error });
}

function closeOutcome(issues: readonly NodeHostTeardownIssue[]): NodeHostCloseReport["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "closed" : "failed";
}

function observeOperation<Value>(
  operation: () => Value | Promise<Value>,
): Promise<ObservedOperation<Value>> {
  try {
    return Promise.resolve(operation()).then(
      (value) => Object.freeze({ kind: "fulfilled" as const, value }),
      (cause: unknown) => Object.freeze({ kind: "rejected" as const, cause }),
    );
  } catch (cause: unknown) {
    return Promise.resolve(Object.freeze({ kind: "rejected" as const, cause }));
  }
}

function openValidationError(cause: unknown): Error {
  if (cause instanceof NodeTerminalHostError || cause instanceof PlatformAdapterError) return cause;
  return toHostError("validate platform route", cause, "SYTUI_HOST_OPEN_FAILURE");
}
