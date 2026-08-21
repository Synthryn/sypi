import {
  isContractIdentifier,
  redactedCauseMetadata,
  type ContractCauseMetadata,
} from "@sytui/spec";

import {
  type CapabilityLedger,
  type CapabilityModeState,
  type CapabilityRecognition,
  type CapabilityState,
} from "./capability.ts";
import type { InputReplyEvent } from "./index.ts";

export const DEFAULT_TIMEOUT_MS = 250;
export const DEFAULT_MAX_REPLIES = 8;
export const MAX_PROBE_TIMEOUT_MS = 5_000;
export const DEFAULT_LIFECYCLE_TIMEOUT_MS = 250;
export const MAX_LIFECYCLE_TIMEOUT_MS = 5_000;
export const MAX_REPLIES = 64;
export const MAX_QUERY_PARAMETERS = 32;
export const MAX_QUERY_PARAMETER_LENGTH = 128;
export const UINT64_MAX = 18_446_744_073_709_551_615n;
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

export interface NormalizedProbe {
  readonly probeId: string;
  readonly feature: string;
  readonly query: TerminalProbeQuery;
  readonly timeoutMs: number;
  readonly maxReplies: number;
  readonly resolve: CapabilityProbe["resolve"];
}

export interface ProbeCompletion {
  readonly state: CapabilityState;
  readonly recognition?: CapabilityRecognition;
  readonly modeState?: CapabilityModeState;
  readonly immediatePeer?: string | null;
  readonly presentationObservation?: boolean;
}

export interface ActiveProbe {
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

export type ObservedResult<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

export type LifecycleResult<Value> =
  | ObservedResult<Value>
  | Readonly<{ readonly kind: "timed-out" }>;

export interface DeferredOperation<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

export function activeSnapshot(active: ActiveProbe): ActiveProbeSnapshot {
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

export function observeOperation<Value>(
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

export function deferredOperation<Value>(): DeferredOperation<Value> {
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

export const defaultLifecycleScheduler: ProbeLifecycleScheduler = Object.freeze({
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

export function lifecycleTimeoutFailure(operation: string, timeoutMs: number): ProbeBrokerError {
  return new ProbeBrokerError(
    "SYTUI_PROBE_LIFECYCLE_TIMEOUT",
    `${operation} within ${timeoutMs}ms`,
    `${operation} exceeded its lifecycle deadline`,
    "restore the terminal boundary before starting another probe",
  );
}

export function normalizeProbe(probe: CapabilityProbe): NormalizedProbe {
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

export function validateResolution(resolution: ProbeResolution): void {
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

export function validateLease(lease: ProbeParserLeaseToken, context: ProbeLeaseContext): void {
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

export function validateIdentifier(value: string, label: string): string {
  if (isContractIdentifier(value)) return value;
  throw invalidDefinition(
    `a bounded ${label} identifier`,
    typeof value === "string" ? value : "invalid value",
    `provide a valid ${label} identifier`,
  );
}

export function validateUint64(value: string, label: string): string {
  if (/^(0|[1-9]\d{0,19})$/u.test(value) && BigInt(value) <= UINT64_MAX) return value;
  throw invalidDefinition(
    `a canonical unsigned 64-bit ${label}`,
    typeof value === "string" ? value : "invalid value",
    `provide ${label} as canonical decimal text`,
  );
}

export function validateBoundedLimit(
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

export function brokerFailure(
  code: ProbeBrokerErrorCode,
  expected: string,
  received: string,
  remedy: string,
  cause: unknown,
): ProbeBrokerError {
  return new ProbeBrokerError(code, expected, received, remedy, redactedCauseMetadata(cause));
}
