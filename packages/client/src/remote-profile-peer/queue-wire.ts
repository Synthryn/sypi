import { isChildWorkStatus } from "../../../protocol/src/child-work-contract.ts";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import type { RuntimeClientSnapshot } from "../snapshot.ts";
import { checkedAs, text } from "./wire.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

export interface RemoteActiveStopTarget {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly execution: ExecutionIdentity;
  readonly status: "active" | "stopping";
}

const historyIdentity = (value: unknown): boolean =>
  isRecord(value) && ["runtimeId", "historyId", "sessionId"].every((key) => text(value[key]));

export function privateRuntimeQueue(value: unknown): NonNullable<RuntimeClientSnapshot["queue"]> {
  if (
    !isRecord(value) ||
    !text(value["epoch"]) ||
    typeof value["cursor"] !== "string" ||
    !/^(0|[1-9]\d*)$/u.test(value["cursor"]) ||
    value["providerCapacity"] !== 1 ||
    !Array.isArray(value["pausedSessions"]) ||
    value["pausedSessions"].some((identity: unknown) => {
      return (
        !isRecord(identity) ||
        !["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key]))
      );
    }) ||
    !["fifo", "single-controller"].includes(String(value["mode"])) ||
    (value["controller"] !== null && !text(value["controller"])) ||
    !Array.isArray(value["rows"]) ||
    !Array.isArray(value["approvals"]) ||
    !Array.isArray(value["waitingApprovals"]) ||
    value["waitingApprovals"].some(
      (waiting: unknown) =>
        !isRecord(waiting) ||
        (waiting["identity"] !== undefined && !historyIdentity(waiting["identity"])),
    ) ||
    (value["children"] !== undefined &&
      (!Array.isArray(value["children"]) || !value["children"].every(isChildWorkStatus))) ||
    value["rows"].some((row: unknown) => {
      if (!isRecord(row) || !isRecord(row["scope"]) || !isRecord(row["scope"]["identity"]))
        return true;
      const identity = row["scope"]["identity"];
      return (
        !["runtimeId", "historyId", "sessionId"].every((key) => text(identity[key])) ||
        !text(row["scope"]["clientId"]) ||
        !text(row["scope"]["submissionId"]) ||
        !text(row["version"]) ||
        !text(row["profileId"]) ||
        typeof row["text"] !== "string" ||
        row["text"].length > 200 ||
        typeof row["admissionSequence"] !== "string" ||
        !/^[1-9]\d*$/u.test(row["admissionSequence"]) ||
        !["queued", "running", "suspended", "removed", "completed", "failed", "cancelled"].includes(
          String(row["state"]),
        )
      );
    })
  )
    throw new Error("private runtime returned an invalid queue");
  // Rows are checked in `.some` callbacks, which cannot narrow; approvals are checked only as an array and waitingApprovals only for their identity.
  return checkedAs<NonNullable<RuntimeClientSnapshot["queue"]>>(value);
}

export function privateOmissions(value: unknown): readonly "appearance.sidebar"[] {
  if (
    !Array.isArray(value) ||
    value.length > 1 ||
    value.some((item) => item !== "appearance.sidebar")
  )
    throw new Error("invalid private profile omissions");
  return value.map(() => "appearance.sidebar" as const);
}

export function stopIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    !value.includes("\0")
  );
}

export function privateRuntimeActiveStop(value: unknown): RemoteActiveStopTarget | undefined {
  if (value === undefined) return undefined;
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    (value["status"] !== "active" && value["status"] !== "stopping") ||
    !stopIdentifier(value["submissionId"]) ||
    !isRecord(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3 ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  )
    throw new Error("private runtime returned an invalid active stop target");
  const identity = value["identity"];
  const execution = value["execution"];
  if (
    !stopIdentifier(identity["runtimeId"]) ||
    !stopIdentifier(identity["historyId"]) ||
    !stopIdentifier(identity["sessionId"]) ||
    !stopIdentifier(execution["profileId"]) ||
    !stopIdentifier(execution["runId"]) ||
    !stopIdentifier(execution["generation"]) ||
    !stopIdentifier(execution["configRevision"])
  )
    throw new Error("private runtime returned an invalid active stop target");
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    submissionId: value["submissionId"],
    execution: {
      profileId: execution["profileId"],
      runId: execution["runId"],
      generation: execution["generation"],
      configRevision: execution["configRevision"],
    },
    status: value["status"],
  };
}

export function stopAcknowledged(
  value: unknown,
  identity: EventHistoryIdentity,
  submissionId: string,
  execution: ExecutionIdentity,
): boolean {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 4 ||
    value["status"] !== "pending" ||
    value["submissionId"] !== submissionId ||
    !isRecord(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3 ||
    !isRecord(value["execution"]) ||
    Object.keys(value["execution"]).length !== 4
  )
    return false;
  const receivedIdentity = value["identity"];
  const receivedExecution = value["execution"];
  return (
    receivedIdentity["runtimeId"] === identity.runtimeId &&
    receivedIdentity["historyId"] === identity.historyId &&
    receivedIdentity["sessionId"] === identity.sessionId &&
    receivedExecution["profileId"] === execution.profileId &&
    receivedExecution["runId"] === execution.runId &&
    receivedExecution["generation"] === execution.generation &&
    receivedExecution["configRevision"] === execution.configRevision
  );
}
