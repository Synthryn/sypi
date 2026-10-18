import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  parseConversationTextParts,
  type ConversationTextPart,
} from "../storage/conversation-text.ts";

export interface RecordedMessagePage {
  readonly identity: EventHistoryIdentity;
  readonly status: "available" | "unavailable";
  readonly submissionId: string | null;
  readonly profileId: string | null;
  readonly admissionSequence: string | null;
  readonly messages: readonly ConversationTextPart[];
  readonly cursor: string | null;
  readonly nextCursor: string | null;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

function cursor(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7e]{1,16384}$/u.test(value);
}

export function parseRecordedMessagePage(value: unknown): RecordedMessagePage | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const keys = [
    "identity",
    "status",
    "submissionId",
    "profileId",
    "admissionSequence",
    "messages",
    "cursor",
    "nextCursor",
  ];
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
  const messages = parseConversationTextParts(row["messages"]);
  if (!messages || messages.length > 8) return undefined;
  const submissionId = row["submissionId"];
  const profileId = row["profileId"];
  const sequence = row["admissionSequence"];
  const current = row["cursor"];
  const next = row["nextCursor"];
  if (row["status"] === "available") {
    if (
      !identifier(submissionId) ||
      !identifier(profileId) ||
      typeof sequence !== "string" ||
      !/^(?:0|[1-9]\d{0,127})$/u.test(sequence) ||
      !cursor(current) ||
      (next !== null && !cursor(next)) ||
      next === current ||
      (messages.length === 0 && next !== null) ||
      (messages.at(-1)?.final === false && next === null)
    )
      return undefined;
  } else if (
    row["status"] !== "unavailable" ||
    submissionId !== null ||
    profileId !== null ||
    sequence !== null ||
    current !== null ||
    next !== null ||
    messages.length !== 0
  )
    return undefined;
  return {
    identity: {
      runtimeId: identity["runtimeId"],
      historyId: identity["historyId"],
      sessionId: identity["sessionId"],
    },
    status: row["status"],
    submissionId: submissionId as string | null,
    profileId: profileId as string | null,
    admissionSequence: sequence as string | null,
    messages,
    cursor: current as string | null,
    nextCursor: next as string | null,
  };
}
