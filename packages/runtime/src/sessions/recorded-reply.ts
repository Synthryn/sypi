import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

export interface RecordedReplyPreview {
  readonly identity: EventHistoryIdentity;
  readonly status: "available" | "unavailable";
  readonly submissionId: string | null;
  readonly profileId: string | null;
  readonly admissionSequence: string | null;
  readonly text: string | null;
  readonly truncated: boolean;
}

function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

export function parseRecordedReplyPreview(value: unknown): RecordedReplyPreview | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const keys = [
    "identity",
    "status",
    "submissionId",
    "profileId",
    "admissionSequence",
    "text",
    "truncated",
  ];
  if (Object.keys(row).length !== keys.length || !keys.every((key) => Object.hasOwn(row, key)))
    return undefined;
  const identity = row["identity"];
  if (identity === null || typeof identity !== "object" || Array.isArray(identity))
    return undefined;
  const scope = identity as Record<string, unknown>;
  if (
    Object.keys(scope).length !== 3 ||
    !identifier(scope["runtimeId"]) ||
    !identifier(scope["historyId"]) ||
    !identifier(scope["sessionId"])
  )
    return undefined;
  const submissionId = row["submissionId"];
  const profileId = row["profileId"];
  const sequence = row["admissionSequence"];
  if (
    (submissionId !== null && !identifier(submissionId)) ||
    (profileId !== null && !identifier(profileId)) ||
    (sequence !== null &&
      (typeof sequence !== "string" || !/^(?:0|[1-9]\d{0,127})$/u.test(sequence)))
  )
    return undefined;
  if (
    (submissionId === null) !== (sequence === null) ||
    (profileId !== null && submissionId === null)
  )
    return undefined;
  const text = row["text"];
  const truncated = row["truncated"];
  if (typeof truncated !== "boolean") return undefined;
  if (row["status"] === "available") {
    if (
      submissionId === null ||
      profileId === null ||
      sequence === null ||
      typeof text !== "string" ||
      text.length === 0
    )
      return undefined;
    const bytes = new TextEncoder().encode(text);
    if (bytes.length > 4096 || new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes) !== text)
      return undefined;
  } else if (row["status"] !== "unavailable" || text !== null || truncated) return undefined;
  return {
    identity: {
      runtimeId: scope["runtimeId"],
      historyId: scope["historyId"],
      sessionId: scope["sessionId"],
    },
    status: row["status"],
    submissionId,
    profileId,
    admissionSequence: sequence,
    text: text as string | null,
    truncated,
  };
}
