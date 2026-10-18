import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  parseConversationAdmissions,
  type ConversationAdmission,
} from "../storage/conversation-admissions.ts";

export interface RecordedAdmissionPage {
  readonly identity: EventHistoryIdentity;
  readonly admissions: readonly ConversationAdmission[];
  readonly cursor: string;
  readonly nextCursor: string | null;
  readonly metadataTiming: "current-records";
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      new TextEncoder().encode(value),
    ) === value
  );
}

function cursor(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,16384}$/u.test(value);
}

export function parseRecordedAdmissionPage(value: unknown): RecordedAdmissionPage | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const keys = ["identity", "admissions", "cursor", "nextCursor", "metadataTiming"];
  if (Object.keys(row).length !== keys.length || !keys.every((key) => Object.hasOwn(row, key)))
    return undefined;
  const rawIdentity = row["identity"];
  if (rawIdentity === null || typeof rawIdentity !== "object" || Array.isArray(rawIdentity))
    return undefined;
  const identity = rawIdentity as Record<string, unknown>;
  if (
    Object.keys(identity).length !== 3 ||
    !["runtimeId", "historyId", "sessionId"].every((key) => Object.hasOwn(identity, key)) ||
    !identifier(identity["runtimeId"]) ||
    !identifier(identity["historyId"]) ||
    !identifier(identity["sessionId"])
  )
    return undefined;
  const admissions = parseConversationAdmissions(row["admissions"]);
  const current = row["cursor"];
  const next = row["nextCursor"];
  if (
    !admissions ||
    !cursor(current) ||
    (next !== null && !cursor(next)) ||
    next === current ||
    (admissions.length === 0 && next !== null) ||
    row["metadataTiming"] !== "current-records"
  )
    return undefined;
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    admissions,
    cursor: current,
    nextCursor: next,
    metadataTiming: "current-records",
  };
}
