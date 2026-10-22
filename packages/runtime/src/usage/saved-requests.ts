import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { JournalDiscoveryBatch, JournalDiscoverySubmission } from "../storage/journal.ts";
import type { SavedSessionView } from "../storage/session-views.ts";

export interface SavedSessionRequest {
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly recovery: JournalDiscoverySubmission["recovery"];
  readonly viewStatus: SavedSessionView["status"] | null;
}

export interface SavedSessionRequests {
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  readonly requests: readonly SavedSessionRequest[];
  readonly truncated: boolean;
}

export interface SavedSessionRequestPage {
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  readonly requests: readonly SavedSessionRequest[];
  readonly cursor: string;
  readonly nextCursor: string | null;
  readonly metadataTiming: "current-records";
}

export function parseSavedSessionRequestPage(value: unknown): SavedSessionRequestPage | null {
  if (
    !record(value) ||
    !keys(value, ["identity", "profileId", "requests", "cursor", "nextCursor", "metadataTiming"]) ||
    value["metadataTiming"] !== "current-records" ||
    typeof value["cursor"] !== "string" ||
    !/^[\x21-\x7e]{1,16384}$/u.test(value["cursor"]) ||
    (value["nextCursor"] !== null &&
      (typeof value["nextCursor"] !== "string" ||
        !/^[\x21-\x7e]{1,16384}$/u.test(value["nextCursor"]) ||
        value["nextCursor"] === value["cursor"])) ||
    !Array.isArray(value["requests"]) ||
    value["requests"].length > 64
  )
    return null;
  const verified = parseSavedSessionRequests({
    identity: value["identity"],
    profileId: value["profileId"],
    requests: value["requests"].toReversed(),
    truncated: value["nextCursor"] !== null,
  });
  if (!verified) return null;
  return {
    identity: verified.identity,
    profileId: verified.profileId,
    requests: verified.requests.toReversed(),
    cursor: value["cursor"],
    nextCursor: value["nextCursor"],
    metadataTiming: "current-records",
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function keys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function sameIdentity(left: EventHistoryIdentity, right: EventHistoryIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

export function parseSavedSessionRequests(value: unknown): SavedSessionRequests | null {
  if (
    !record(value) ||
    !keys(value, ["identity", "profileId", "requests", "truncated"]) ||
    !record(value["identity"]) ||
    !keys(value["identity"], ["runtimeId", "historyId", "sessionId"]) ||
    !identifier(value["identity"]["runtimeId"]) ||
    !identifier(value["identity"]["historyId"]) ||
    !identifier(value["identity"]["sessionId"]) ||
    !identifier(value["profileId"]) ||
    value["identity"]["sessionId"] !== value["profileId"] ||
    !Array.isArray(value["requests"]) ||
    value["requests"].length > 64 ||
    typeof value["truncated"] !== "boolean" ||
    (value["truncated"] && value["requests"].length !== 64)
  )
    return null;
  const requests: SavedSessionRequest[] = [];
  const seen = new Set<string>();
  let previous = 0n;
  for (const item of value["requests"]) {
    if (
      !record(item) ||
      !keys(item, ["submissionId", "admissionSequence", "recovery", "viewStatus"]) ||
      !identifier(item["submissionId"]) ||
      seen.has(item["submissionId"]) ||
      typeof item["admissionSequence"] !== "string" ||
      !/^[1-9]\d{0,127}$/u.test(item["admissionSequence"]) ||
      !["pending", "outcome-unknown", "completed", "terminal"].includes(
        item["recovery"] as string,
      ) ||
      (item["viewStatus"] !== null &&
        ![
          "completed",
          "provider-failed",
          "invalid-tool-batch",
          "continuation-required",
          "reconciliation-required",
        ].includes(item["viewStatus"] as string))
    )
      return null;
    const sequence = BigInt(item["admissionSequence"]);
    if (sequence <= previous) return null;
    previous = sequence;
    seen.add(item["submissionId"]);
    requests.push({
      submissionId: item["submissionId"],
      admissionSequence: item["admissionSequence"],
      recovery: item["recovery"] as SavedSessionRequest["recovery"],
      viewStatus: item["viewStatus"] as SavedSessionRequest["viewStatus"],
    });
  }
  return {
    identity: {
      runtimeId: value["identity"]["runtimeId"],
      historyId: value["identity"]["historyId"],
      sessionId: value["identity"]["sessionId"],
    },
    profileId: value["profileId"],
    requests,
    truncated: value["truncated"],
  };
}

export function savedSessionRequests(
  identity: EventHistoryIdentity,
  profileId: string,
  clientId: string | null,
  discovery: JournalDiscoveryBatch,
  views: readonly SavedSessionView[],
): SavedSessionRequests {
  const requests = discovery.submissions.map(({ scope, admissionSequence, recovery }) => {
    if (
      !sameIdentity(scope.identity, identity) ||
      (clientId !== null && scope.clientId !== clientId)
    )
      throw new Error("saved request discovery belongs to another identity");
    const matching = views.filter(
      (view) =>
        sameIdentity(view.identity, identity) &&
        view.profileId === profileId &&
        view.clientId === scope.clientId &&
        view.submissionId === scope.submissionId,
    );
    if (matching.length > 1) throw new Error("duplicate saved request view");
    return {
      submissionId: scope.submissionId,
      admissionSequence,
      recovery,
      viewStatus: matching[0]?.status ?? null,
    };
  });
  const result = parseSavedSessionRequests({
    identity,
    profileId,
    requests,
    truncated: discovery.truncated,
  });
  if (!result) throw new Error("invalid saved request metadata");
  return result;
}
