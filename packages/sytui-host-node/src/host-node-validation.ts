import { types as nodeTypes } from "node:util";

import {
  isContractIdentifier,
  type CapabilityEvidenceRecord,
  type CapabilitySnapshot,
  type RouteEvidence,
} from "@sytui/spec";

import type { CapabilityLedgerSnapshot } from "./capability.ts";
import { ModeLeaseError } from "./mode-lease.ts";
import {
  MAX_PROBE_TIMEOUT_MS,
  type ActiveProbeSnapshot,
  type ProbeBrokerSnapshot,
} from "./probe.ts";
import { PlatformAdapterError, type PlatformAdapterAccepted } from "./platform-adapter.ts";
import {
  TerminalSessionError,
  type SessionCloseReport,
  type TerminalSessionSnapshot,
} from "./session.ts";
import {
  HANDLE_CLOSE_UNCONFIRMED,
  HANDLE_OPEN_REFUSAL,
  HANDLE_READ_UNAVAILABLE,
  MAX_ACTIVE_PROBE_REPLIES,
  MAX_MODE_RESTORE_RECORDS,
  MAX_SESSION_CLOSE_ERRORS,
  MAX_TEARDOWN_TIMEOUT_MS,
  UINT64_MAX,
  type NodeHostReadReceipt,
  type NodeHostTeardownTimer,
  type NodeTerminalHandleCloseResult,
  type NodeTerminalHandleOpenResult,
  type NodeTerminalHandleReadResult,
  NodeTerminalHostError,
  type NodeTerminalHostErrorCode,
} from "./host-node-contracts.ts";

export function requireHandleOpenResult(value: unknown): NodeTerminalHandleOpenResult {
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

export function requireHandleReadResult(value: unknown): NodeTerminalHandleReadResult {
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

export function requireHandleCloseResult(value: unknown): NodeTerminalHandleCloseResult {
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

export function requireTeardownTimer(value: unknown): NodeHostTeardownTimer {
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

export function requireSessionCloseReport(value: unknown): SessionCloseReport {
  const validation = validateSessionCloseReport(value);
  if (validation.kind !== "accepted") {
    throw new NodeTerminalHostError(
      "SYTUI_HOST_TEARDOWN_FAILURE",
      "a closed valid terminal session report",
      validation.kind === "overflow"
        ? "an oversized injected terminal session close result"
        : "an invalid injected terminal session close result",
      "repair or replace the injected terminal session",
    );
  }
  return validation.value;
}

export function parseProbeBrokerSnapshot(
  value: unknown,
): ProbeBrokerSnapshot | NodeTerminalHostError {
  if (isProbeBrokerSnapshot(value)) return value;
  return new NodeTerminalHostError(
    "SYTUI_HOST_TEARDOWN_FAILURE",
    "a closed valid probe broker snapshot",
    "an invalid injected probe broker close result",
    "repair or replace the injected probe broker",
  );
}

type SessionCloseReportValidation =
  | Readonly<{ readonly kind: "accepted"; readonly value: SessionCloseReport }>
  | Readonly<{ readonly kind: "invalid" | "overflow" }>;

function validateSessionCloseReport(value: unknown): SessionCloseReportValidation {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, ["errors", "modeReport", "state", "writer"]) ||
    value.state !== "closed" ||
    !isRecord(value.modeReport) ||
    !hasExactOwnDataProperties(value.modeReport, ["errors", "restored"]) ||
    !isRecord(value.writer) ||
    !hasExactOwnDataProperties(value.writer, [
      "activeAcceptedByteOffset",
      "activeTransactionId",
      "queuedBytes",
      "queuedTransactions",
      "state",
    ])
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  const sessionErrors = readClosedArray(value.errors, MAX_SESSION_CLOSE_ERRORS);
  const modeErrors = readClosedArray(value.modeReport.errors, MAX_SESSION_CLOSE_ERRORS);
  const restored = readClosedArray(value.modeReport.restored, MAX_MODE_RESTORE_RECORDS);
  if (
    sessionErrors.kind === "overflow" ||
    modeErrors.kind === "overflow" ||
    restored.kind === "overflow"
  ) {
    return Object.freeze({ kind: "overflow" });
  }
  if (
    sessionErrors.kind !== "accepted" ||
    modeErrors.kind !== "accepted" ||
    restored.kind !== "accepted"
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  const acceptedSessionErrors = readTerminalSessionErrors(sessionErrors.values);
  const acceptedModeErrors = readModeLeaseErrors(modeErrors.values);
  const acceptedRestoreRecords = readTerminalModeRestoreRecords(restored.values);
  if (
    acceptedSessionErrors === null ||
    acceptedModeErrors === null ||
    acceptedRestoreRecords === null
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  if (
    !(
      isWriterState(value.writer.state) &&
      isNonNegativeSafeInteger(value.writer.queuedTransactions) &&
      isNonNegativeSafeInteger(value.writer.queuedBytes) &&
      (value.writer.activeTransactionId === null ||
        isBoundedString(value.writer.activeTransactionId, 128)) &&
      isNonNegativeSafeInteger(value.writer.activeAcceptedByteOffset)
    )
  ) {
    return Object.freeze({ kind: "invalid" });
  }
  return Object.freeze({
    kind: "accepted",
    value: Object.freeze({
      state: "closed",
      modeReport: Object.freeze({
        errors: acceptedModeErrors,
        restored: acceptedRestoreRecords,
      }),
      writer: Object.freeze({
        state: value.writer.state,
        queuedTransactions: value.writer.queuedTransactions,
        queuedBytes: value.writer.queuedBytes,
        activeTransactionId: value.writer.activeTransactionId,
        activeAcceptedByteOffset: value.writer.activeAcceptedByteOffset,
      }),
      errors: acceptedSessionErrors,
    }),
  });
}

export function isProbeBrokerSnapshot(value: unknown): value is ProbeBrokerSnapshot {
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
    isContractIdentifier(value.route) &&
    isUint64String(value.routeGeneration) &&
    isUint64String(value.epoch) &&
    typeof value.firstUsableFrame === "boolean" &&
    (value.active === null ||
      isActiveProbeSnapshot(value.active, value.routeGeneration, value.epoch)) &&
    isNonNegativeSafeInteger(value.quarantinedReplies) &&
    typeof value.cleanupPending === "boolean" &&
    (value.cleanupState === "clean" ||
      value.cleanupState === "failed" ||
      value.cleanupState === "uncertain") &&
    typeof value.closed === "boolean"
  );
}

function isActiveProbeSnapshot(
  value: unknown,
  routeGeneration: string,
  epoch: string,
): value is ActiveProbeSnapshot {
  if (
    !isRecord(value) ||
    !hasExactOwnDataProperties(value, [
      "deadlineMs",
      "epoch",
      "feature",
      "leaseId",
      "maxReplies",
      "phase",
      "probeId",
      "replyCount",
      "routeGeneration",
      "startedAtMs",
    ])
  ) {
    return false;
  }
  return (
    isContractIdentifier(value.probeId) &&
    isContractIdentifier(value.feature) &&
    isContractIdentifier(value.leaseId) &&
    isUint64String(value.routeGeneration) &&
    value.routeGeneration === routeGeneration &&
    isUint64String(value.epoch) &&
    value.epoch === epoch &&
    isNonNegativeSafeInteger(value.startedAtMs) &&
    isNonNegativeSafeInteger(value.deadlineMs) &&
    value.deadlineMs >= value.startedAtMs &&
    value.deadlineMs - value.startedAtMs <= MAX_PROBE_TIMEOUT_MS &&
    isNonNegativeSafeInteger(value.replyCount) &&
    isPositiveSafeInteger(value.maxReplies) &&
    value.maxReplies <= MAX_ACTIVE_PROBE_REPLIES &&
    value.replyCount <= value.maxReplies &&
    (value.phase === "waiting" || (value.phase === "sending" && value.replyCount === 0))
  );
}

function isTerminalSessionError(value: unknown): value is TerminalSessionError {
  return !nodeTypes.isProxy(value) && value instanceof TerminalSessionError;
}

function isModeLeaseError(value: unknown): value is ModeLeaseError {
  return !nodeTypes.isProxy(value) && value instanceof ModeLeaseError;
}

function readTerminalSessionErrors(
  values: readonly unknown[],
): readonly TerminalSessionError[] | null {
  const accepted: TerminalSessionError[] = [];
  for (const value of values) {
    if (!isTerminalSessionError(value)) return null;
    accepted.push(value);
  }
  return Object.freeze(accepted);
}

function readModeLeaseErrors(values: readonly unknown[]): readonly ModeLeaseError[] | null {
  const accepted: ModeLeaseError[] = [];
  for (const value of values) {
    if (!isModeLeaseError(value)) return null;
    accepted.push(value);
  }
  return Object.freeze(accepted);
}

function readTerminalModeRestoreRecords(
  values: readonly unknown[],
): SessionCloseReport["modeReport"]["restored"] | null {
  const accepted: SessionCloseReport["modeReport"]["restored"][number][] = [];
  for (const value of values) {
    if (!isTerminalModeRestoreRecord(value)) return null;
    accepted.push(value);
  }
  return Object.freeze(accepted);
}

function isTerminalModeRestoreRecord(
  value: unknown,
): value is SessionCloseReport["modeReport"]["restored"][number] {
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
    isBoundedString(value.surfaceId, 128) &&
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

function isWriterState(value: unknown): value is SessionCloseReport["writer"]["state"] {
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

export function hostRouteIsCurrent(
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

export function sameRouteEvidence(left: RouteEvidence, right: RouteEvidence): boolean {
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

export function sameCapabilitySnapshot(
  left: CapabilitySnapshot,
  right: CapabilitySnapshot,
): boolean {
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

export function validateTeardownTimeout(value: number): number {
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

export function unavailableReceipt(error: NodeTerminalHostError): NodeHostReadReceipt {
  return Object.freeze({ outcome: "unavailable", events: Object.freeze([]), error });
}

export function toHostError(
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

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    !nodeTypes.isProxy(value) &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

export function hasExactOwnDataProperties(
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

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value.then === "function";
}

type ClosedArrayRead =
  | Readonly<{ readonly kind: "accepted"; readonly values: readonly unknown[] }>
  | Readonly<{ readonly kind: "invalid" | "overflow" }>;

function readClosedArray(value: unknown, maximumLength: number): ClosedArrayRead {
  if (nodeTypes.isProxy(value) || !Array.isArray(value)) {
    return Object.freeze({ kind: "invalid" });
  }
  try {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Array.prototype) return Object.freeze({ kind: "invalid" });
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    const rawLength: unknown = lengthDescriptor?.value;
    if (
      lengthDescriptor === undefined ||
      !("value" in lengthDescriptor) ||
      typeof rawLength !== "number" ||
      !Number.isSafeInteger(rawLength) ||
      rawLength < 0
    ) {
      return Object.freeze({ kind: "invalid" });
    }
    if (rawLength > maximumLength) return Object.freeze({ kind: "overflow" });
    const keys = Reflect.ownKeys(value);
    if (keys.length !== rawLength + 1) return Object.freeze({ kind: "invalid" });
    const values: unknown[] = [];
    for (let index = 0; index < rawLength; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, `${index}`);
      if (descriptor === undefined || !("value" in descriptor) || !descriptor.enumerable) {
        return Object.freeze({ kind: "invalid" });
      }
      values.push(descriptor.value);
    }
    return Object.freeze({ kind: "accepted", values: Object.freeze(values) });
  } catch {
    return Object.freeze({ kind: "invalid" });
  }
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBoundedString(value: unknown, maximumLength: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximumLength;
}

function isUint64String(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 20 || !/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= UINT64_MAX;
  } catch {
    return false;
  }
}

export function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}
