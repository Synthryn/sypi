import {
  validateContractValue,
  type CapabilityEvidenceRecord,
  type CapabilitySnapshot,
  type RouteEvidence,
  type TerminalTransaction,
} from "@sytui/spec";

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
import { ModeLeaseError } from "./mode-lease.ts";
import {
  TerminalSessionError,
  type SessionCloseReport,
  type SessionOutputReceipt,
  type TerminalSession,
  type TerminalSessionSnapshot,
} from "./session.ts";

const MAX_TEARDOWN_TIMEOUT_MS = 5_000;
const MAX_DIAGNOSTIC_LENGTH = 256;
const SENSITIVE_DIAGNOSTIC_PATTERN =
  /\b(?:gh[oprsu]|github_pat|glpat|npm|pk|rk|sk|xox[baprs])[-_][A-Za-z0-9_-]{4,}\b|\bAKIA[0-9A-Z]{16}\b|\bBearer\s+[A-Za-z0-9._~+/=-]{4,}|\b(?:access[_-]?token|api[_-]?key|auth[_-]?token|credential|passwd|password|secret)\b\s*[:=]\s*[^\s,;]+|-----BEGIN\s+(?:EC\s+|OPENSSH\s+|RSA\s+)?PRIVATE\s+KEY-----/iu;

const HANDLE_OPEN_REFUSAL = "injected terminal handle refused the open request";
const HANDLE_READ_UNAVAILABLE = "injected terminal handle reported input unavailable";
const HANDLE_CLOSE_UNCONFIRMED = "injected terminal handle did not confirm closure";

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
    const safeExpected = safeDiagnostic(expected, "a bounded host expectation");
    const safeReceived = safeDiagnostic(received, "an invalid host diagnostic");
    const safeRemedy = safeDiagnostic(remedy, "inspect the typed host failure");
    super(`${code}: ${safeReceived}`);
    this.name = "NodeTerminalHostError";
    this.code = code;
    this.expected = safeExpected;
    this.received = safeReceived;
    this.remedy = safeRemedy;
  }
}

function requireHandleOpenResult(value: unknown): NodeTerminalHandleOpenResult {
  if (!isRecord(value)) throw invalidHandleResult("open");
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "opened") {
    return Object.freeze({ outcome: "opened" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "refused" &&
    typeof value.reason === "string"
  ) {
    return Object.freeze({ outcome: "refused", reason: HANDLE_OPEN_REFUSAL });
  }
  throw invalidHandleResult("open");
}

function requireHandleReadResult(value: unknown): NodeTerminalHandleReadResult {
  if (!isRecord(value)) throw invalidHandleResult("read");
  if (
    hasExactOwnDataProperties(value, ["input", "outcome"]) &&
    value.outcome === "input" &&
    (typeof value.input === "string" || value.input instanceof Uint8Array)
  ) {
    return Object.freeze({ outcome: "input", input: value.input });
  }
  if (
    hasExactOwnDataProperties(value, ["columns", "outcome", "rows"]) &&
    value.outcome === "resize" &&
    isPositiveSafeInteger(value.columns) &&
    isPositiveSafeInteger(value.rows)
  ) {
    return Object.freeze({ outcome: "resize", columns: value.columns, rows: value.rows });
  }
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "eof") {
    return Object.freeze({ outcome: "eof" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "unavailable" &&
    typeof value.reason === "string"
  ) {
    return Object.freeze({ outcome: "unavailable", reason: HANDLE_READ_UNAVAILABLE });
  }
  throw invalidHandleResult("read");
}

function requireHandleCloseResult(value: unknown): NodeTerminalHandleCloseResult {
  if (!isRecord(value)) throw invalidHandleResult("close", "SYTUI_HOST_TEARDOWN_FAILURE");
  if (hasExactOwnDataProperties(value, ["outcome"]) && value.outcome === "closed") {
    return Object.freeze({ outcome: "closed" });
  }
  if (
    hasExactOwnDataProperties(value, ["outcome", "reason"]) &&
    value.outcome === "uncertain" &&
    typeof value.reason === "string"
  ) {
    return Object.freeze({ outcome: "uncertain", reason: HANDLE_CLOSE_UNCONFIRMED });
  }
  throw invalidHandleResult("close", "SYTUI_HOST_TEARDOWN_FAILURE");
}

function invalidHandleResult(
  operation: "close" | "open" | "read",
  code: NodeTerminalHostErrorCode = "SYTUI_HOST_HANDLE_FAILURE",
): NodeTerminalHostError {
  return new NodeTerminalHostError(
    code,
    `a closed valid injected terminal handle ${operation} result`,
    `an invalid injected terminal handle ${operation} result`,
    "repair or replace the injected terminal handle",
  );
}

function requireTeardownTimer(value: unknown): NodeHostTeardownTimer {
  if (!isRecord(value) || !isPromiseLike(value.expired) || typeof value.cancel !== "function") {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TEARDOWN_FAILURE",
      "an injected teardown timer with one expiration promise and cancel operation",
      "an invalid injected teardown timer",
      "repair or replace the injected teardown scheduler",
    );
  }
  const timer = value;
  const cancel = value.cancel;
  return Object.freeze({
    expired: Promise.resolve(value.expired).then(() => undefined),
    cancel: () => {
      Reflect.apply(cancel, timer, []);
    },
  });
}

function requireSessionCloseReport(value: unknown): SessionCloseReport {
  if (!isSessionCloseReport(value)) {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TEARDOWN_FAILURE",
      "a closed valid terminal session report",
      "an invalid injected terminal session close result",
      "repair or replace the injected terminal session",
    );
  }
  return value;
}

function parseProbeBrokerSnapshot(value: unknown): ProbeBrokerSnapshot | NodeTerminalHostError {
  if (isProbeBrokerSnapshot(value)) return value;
  return new NodeTerminalHostError(
    "SYTUI_HOST_TEARDOWN_FAILURE",
    "a closed valid probe broker snapshot",
    "an invalid injected probe broker close result",
    "repair or replace the injected probe broker",
  );
}

function isSessionCloseReport(value: unknown): value is SessionCloseReport {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["errors", "modeReport", "state", "writer"]) ||
    value.state !== "closed" ||
    !Array.isArray(value.errors) ||
    !value.errors.every((error) => error instanceof TerminalSessionError) ||
    !isRecord(value.modeReport) ||
    !hasExactOwnDataProperties(value.modeReport, ["errors", "restored"]) ||
    !Array.isArray(value.modeReport.restored) ||
    !value.modeReport.restored.every(isTerminalModeRestoreRecord) ||
    !Array.isArray(value.modeReport.errors) ||
    !value.modeReport.errors.every((error) => error instanceof ModeLeaseError) ||
    !isRecord(value.writer) ||
    !hasExactOwnDataProperties(value.writer, [
      "activeAcceptedByteOffset",
      "activeTransactionId",
      "queuedBytes",
      "queuedTransactions",
      "state",
    ])
  ) {
    return false;
  }
  return (
    isWriterState(value.writer.state) &&
    isNonNegativeSafeInteger(value.writer.queuedTransactions) &&
    isNonNegativeSafeInteger(value.writer.queuedBytes) &&
    (value.writer.activeTransactionId === null ||
      typeof value.writer.activeTransactionId === "string") &&
    isNonNegativeSafeInteger(value.writer.activeAcceptedByteOffset)
  );
}

function isProbeBrokerSnapshot(value: unknown): value is ProbeBrokerSnapshot {
  return (
    isRecord(value) &&
    hasExactOwnDataProperties(value, [
      "active",
      "cleanupPending",
      "cleanupState",
      "closed",
      "epoch",
      "firstUsableFrame",
      "quarantinedReplies",
      "route",
      "routeGeneration",
    ]) &&
    typeof value.route === "string" &&
    typeof value.routeGeneration === "string" &&
    typeof value.epoch === "string" &&
    typeof value.firstUsableFrame === "boolean" &&
    (value.active === null || isRecord(value.active)) &&
    isNonNegativeSafeInteger(value.quarantinedReplies) &&
    typeof value.cleanupPending === "boolean" &&
    (value.cleanupState === "clean" ||
      value.cleanupState === "failed" ||
      value.cleanupState === "uncertain") &&
    typeof value.closed === "boolean"
  );
}

function isTerminalModeRestoreRecord(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactOwnDataProperties(value, [
      "count",
      "mode",
      "priorState",
      "state",
      "surfaceId",
      "surfaceKind",
      "targetState",
    ]) &&
    isTerminalMode(value.mode) &&
    typeof value.surfaceId === "string" &&
    isModeSurfaceKind(value.surfaceKind) &&
    value.count === 0 &&
    isModePriorState(value.priorState) &&
    value.targetState === "enabled" &&
    value.state === "released"
  );
}

function isTerminalMode(value: unknown): boolean {
  return (
    value === "alternate-screen" ||
    value === "bracketed-paste" ||
    value === "cursor" ||
    value === "focus" ||
    value === "mouse" ||
    value === "raw"
  );
}

function isModeSurfaceKind(value: unknown): boolean {
  return value === "fixed" || value === "fullscreen" || value === "inline";
}

function isModePriorState(value: unknown): boolean {
  return value === "disabled" || value === "enabled" || value === "unknown";
}

function isWriterState(value: unknown): boolean {
  return (
    value === "backpressure" ||
    value === "closed" ||
    value === "desynchronized" ||
    value === "failed" ||
    value === "idle" ||
    value === "suspended" ||
    value === "writing"
  );
}

function hostRouteIsCurrent(
  accepted: PlatformAdapterAccepted,
  session: TerminalSessionSnapshot,
  capabilities: CapabilityLedgerSnapshot,
  probes: ProbeBrokerSnapshot,
): boolean {
  return (
    session.routeGeneration === accepted.route.routeGeneration &&
    capabilities.route === accepted.route.routeId &&
    capabilities.routeGeneration === accepted.route.routeGeneration &&
    probes.route === accepted.route.routeId &&
    probes.routeGeneration === accepted.route.routeGeneration
  );
}

function sameRouteEvidence(left: RouteEvidence, right: RouteEvidence): boolean {
  return (
    left.routeId === right.routeId &&
    left.routeGeneration === right.routeGeneration &&
    left.observedAt === right.observedAt &&
    left.topology.length === right.topology.length &&
    left.topology.every((hop, index) => {
      const other = right.topology[index];
      return (
        other !== undefined &&
        hop.kind === other.kind &&
        hop.name === other.name &&
        hop.version === other.version &&
        hop.configurationHash === other.configurationHash
      );
    })
  );
}

function sameCapabilitySnapshot(left: CapabilitySnapshot, right: CapabilitySnapshot): boolean {
  return (
    left.routeGeneration === right.routeGeneration &&
    left.evidence.length === right.evidence.length &&
    left.evidence.every((record) =>
      right.evidence.some((candidate) => sameCapabilityEvidence(record, candidate)),
    )
  );
}

function sameCapabilityEvidence(
  left: CapabilityEvidenceRecord,
  right: CapabilityEvidenceRecord,
): boolean {
  return (
    left.feature === right.feature &&
    left.state === right.state &&
    left.source === right.source &&
    left.routeGeneration === right.routeGeneration &&
    left.recognition === right.recognition &&
    left.conflict === right.conflict
  );
}

function lateResultIssues(
  stage: NodeHostTeardownStage,
  value: unknown,
): readonly NodeHostTeardownIssue[] {
  if (stage === "probes") {
    const snapshot = parseProbeBrokerSnapshot(value);
    if (snapshot instanceof NodeTerminalHostError) {
      return Object.freeze([teardownIssue("probes", "failed", snapshot)]);
    }
    return probeCloseIssues(snapshot, true);
  }
  if (stage === "session") {
    try {
      const report = requireSessionCloseReport(value);
      return sessionCloseIssues(report, true);
    } catch (cause: unknown) {
      return Object.freeze([
        teardownIssue(
          "session",
          "failed",
          toHostError("late session teardown", cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
        ),
      ]);
    }
  }
  try {
    const result = requireHandleCloseResult(value);
    if (result.outcome === "closed") return Object.freeze([]);
    return Object.freeze([
      teardownIssue(
        "handle",
        "uncertain",
        new NodeTerminalHostError(
          "SYTUI_HOST_TEARDOWN_UNCERTAIN",
          "a confirmed late terminal handle close",
          result.reason,
          "discard the route and verify the declared platform teardown externally",
        ),
      ),
    ]);
  } catch (cause: unknown) {
    return Object.freeze([
      teardownIssue(
        "handle",
        "failed",
        toHostError("late handle teardown", cause, "SYTUI_HOST_TEARDOWN_FAILURE"),
      ),
    ]);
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

type TeardownDeadlineResult =
  | Readonly<{ readonly kind: "deadline-expired" }>
  | Readonly<{ readonly kind: "deadline-failed"; readonly cause: unknown }>;

interface TeardownDeadline {
  readonly result: Promise<TeardownDeadlineResult>;
  cancel(): NodeTerminalHostError | null;
}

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
  #eofReceipt: NodeHostReadReceipt | null = null;
  #handleCloseOperation: Promise<NodeTerminalHandleCloseResult> | null = null;
  #handleOpenAttempt: Promise<ObservedOperation<NodeTerminalHandleOpenResult>> | null = null;
  #handleOwnershipAttempted = false;
  readonly #openCancellation: Promise<void>;
  #openCancellationResolve: (() => void) | null = null;
  #openOperation: Promise<NodeTerminalHostSnapshot> | null = null;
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
    try {
      const rawResult: unknown = await this.#handle.read();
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
      const result = requireHandleReadResult(rawResult);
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
            result.value.reason,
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

function safeDiagnostic(value: string, fallback: string): string {
  if (value.length === 0 || value.length > MAX_DIAGNOSTIC_LENGTH || hasControlCharacter(value)) {
    return fallback;
  }
  return SENSITIVE_DIAGNOSTIC_PATTERN.test(value) ? "<redacted>" : value;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasExactOwnDataProperties(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      return false;
    }
    return expected.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && "value" in descriptor && descriptor.enumerable === true;
    });
  } catch {
    return false;
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value.then === "function";
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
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

function probeCloseIssues(
  snapshot: ProbeBrokerSnapshot,
  late: boolean,
): readonly NodeHostTeardownIssue[] {
  const terminallyClosed = snapshot.closed && snapshot.active === null && !snapshot.cleanupPending;
  if (!terminallyClosed) {
    const outcome = snapshot.cleanupState === "failed" ? "failed" : "uncertain";
    return Object.freeze([
      teardownIssue(
        "probes",
        outcome,
        new NodeTerminalHostError(
          outcome === "uncertain" ? "SYTUI_HOST_TEARDOWN_UNCERTAIN" : "SYTUI_HOST_TEARDOWN_FAILURE",
          `a terminally closed ${late ? "late " : ""}probe broker with no active or pending cleanup`,
          "probe broker closure was not confirmed",
          "discard the route and finish probe cleanup before reopening it",
        ),
      ),
    ]);
  }
  if (snapshot.cleanupState === "clean") return Object.freeze([]);
  const outcome = snapshot.cleanupState === "uncertain" ? "uncertain" : "failed";
  return Object.freeze([
    teardownIssue(
      "probes",
      outcome,
      new NodeTerminalHostError(
        outcome === "uncertain" ? "SYTUI_HOST_TEARDOWN_UNCERTAIN" : "SYTUI_HOST_TEARDOWN_FAILURE",
        `a clean ${late ? "late " : ""}probe broker teardown`,
        `probe cleanup ${snapshot.cleanupState}`,
        `inspect the ${late ? "late " : ""}probe cleanup state before reopening the route`,
      ),
    ),
  ]);
}

function sessionCloseIssues(
  report: SessionCloseReport,
  late: boolean,
): readonly NodeHostTeardownIssue[] {
  const issues = report.errors.map((error) =>
    teardownIssue(
      "session",
      "failed",
      new NodeTerminalHostError(
        "SYTUI_HOST_TEARDOWN_FAILURE",
        `successful ${late ? "late " : ""}terminal state restoration`,
        error.code,
        error.remedy,
      ),
    ),
  );
  const modeFailureReported = report.errors.some(
    (error) => error.code === "SYTUI_SESSION_RESTORE_FAILURE",
  );
  if (report.modeReport.errors.length > 0 && !modeFailureReported) {
    issues.push(
      ...report.modeReport.errors.map((error) =>
        teardownIssue(
          "session",
          "failed",
          new NodeTerminalHostError(
            "SYTUI_HOST_TEARDOWN_FAILURE",
            `a reported ${late ? "late " : ""}terminal mode restoration failure`,
            error.code,
            "discard the route and verify terminal mode restoration before reopening it",
          ),
        ),
      ),
    );
  }
  if (!writerIsTerminallyClosed(report.writer)) {
    issues.push(
      teardownIssue(
        "session",
        "uncertain",
        new NodeTerminalHostError(
          "SYTUI_HOST_TEARDOWN_UNCERTAIN",
          `a terminally closed ${late ? "late " : ""}writer with no queued or active output`,
          "terminal writer closure was not confirmed",
          "discard the route and settle all writer output before reopening it",
        ),
      ),
    );
  }
  return Object.freeze(issues);
}

function writerIsTerminallyClosed(writer: SessionCloseReport["writer"]): boolean {
  return (
    writer.state === "closed" &&
    writer.queuedTransactions === 0 &&
    writer.queuedBytes === 0 &&
    writer.activeTransactionId === null &&
    writer.activeAcceptedByteOffset === 0
  );
}

function stepOutcome(issues: readonly NodeHostTeardownIssue[]): NodeHostTeardownStep["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "completed" : "failed";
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
