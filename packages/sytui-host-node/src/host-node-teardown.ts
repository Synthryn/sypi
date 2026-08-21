import { PlatformAdapterError } from "./platform-adapter.ts";
import type { ProbeBrokerSnapshot } from "./probe.ts";
import type { SessionCloseReport } from "./session.ts";
import {
  NodeTerminalHostError,
  type NodeHostCloseReport,
  type NodeHostTeardownIssue,
  type NodeHostTeardownStage,
  type NodeHostTeardownStep,
} from "./host-node-contracts.ts";
import {
  parseProbeBrokerSnapshot,
  requireHandleCloseResult,
  requireSessionCloseReport,
  toHostError,
} from "./host-node-validation.ts";

export type ObservedOperation<Value> =
  | Readonly<{ readonly kind: "fulfilled"; readonly value: Value }>
  | Readonly<{ readonly kind: "rejected"; readonly cause: unknown }>;

export type BoundedOperation<Value> =
  | ObservedOperation<Value>
  | Readonly<{ readonly kind: "timed-out" }>;

export type TeardownDeadlineResult =
  | Readonly<{ readonly kind: "deadline-expired" }>
  | Readonly<{ readonly kind: "deadline-failed"; readonly cause: unknown }>;

export interface TeardownDeadline {
  readonly result: Promise<TeardownDeadlineResult>;
  cancel(): NodeTerminalHostError | null;
}

export function lateResultIssues(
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

export function teardownIssue(
  stage: NodeHostTeardownStage,
  outcome: NodeHostTeardownIssue["outcome"],
  error: NodeTerminalHostError,
): NodeHostTeardownIssue {
  return Object.freeze({ stage, outcome, error });
}

export function probeCloseIssues(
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

export function sessionCloseIssues(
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

export function stepOutcome(
  issues: readonly NodeHostTeardownIssue[],
): NodeHostTeardownStep["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "completed" : "failed";
}

export function closeOutcome(
  issues: readonly NodeHostTeardownIssue[],
): NodeHostCloseReport["outcome"] {
  if (issues.some((issue) => issue.outcome === "uncertain")) return "uncertain";
  return issues.length === 0 ? "closed" : "failed";
}

export function observeOperation<Value>(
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

export function openValidationError(cause: unknown): Error {
  if (cause instanceof NodeTerminalHostError || cause instanceof PlatformAdapterError) return cause;
  return toHostError("validate platform route", cause, "SYTUI_HOST_OPEN_FAILURE");
}
