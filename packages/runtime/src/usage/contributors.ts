import { createHash } from "node:crypto";
import type { JournalScope } from "../storage/journal.ts";

export type ContributorKind =
  | "profile-instructions"
  | "selected-skill"
  | "user-message"
  | "assistant-message"
  | "tool-result"
  | "tool-definition"
  | "tool-description";
export type ContributorFormat =
  | "responses"
  | "messages"
  | "generate-content"
  | "bedrock-converse"
  | "chat-completions";
export interface RequestContributor {
  readonly ordinal: number;
  readonly sourceId: "unknown";
  readonly redacted: {
    readonly policy: "structure-only-v1";
    readonly kind: ContributorKind;
    readonly format: ContributorFormat;
    readonly content: "redacted";
  };
  readonly checksum: string;
}
export interface ContributorObservation {
  readonly scope: JournalScope;
  readonly effectId: string;
  readonly intentSequence: string;
  readonly contributors: readonly RequestContributor[];
}
export type RecordContributors = (observation: ContributorObservation) => void;
export interface ContributorReadback {
  readonly identity: JournalScope["identity"];
  readonly profileId: string;
  readonly submissionId: string;
  readonly status: "available" | "unknown" | "unavailable";
  readonly requests: readonly {
    readonly effectId: string;
    readonly intentSequence: string;
    readonly status: "available" | "unknown" | "unavailable";
    readonly contributors: readonly RequestContributor[];
  }[];
}
export function requestContributor(
  kind: ContributorKind,
  format: ContributorFormat,
  ordinal: number,
): RequestContributor {
  if (
    !kinds.includes(kind) ||
    !formats.includes(format) ||
    !Number.isSafeInteger(ordinal) ||
    ordinal < 0 ||
    ordinal >= 4096
  )
    throw new TypeError("invalid request contributor");
  // Hash only this explicit representation: raw content changes intentionally collide.
  const redacted = Object.freeze({
    policy: "structure-only-v1" as const,
    kind,
    format,
    content: "redacted" as const,
  });
  return Object.freeze({
    ordinal,
    sourceId: "unknown",
    redacted,
    checksum: `sha256:${createHash("sha256").update(JSON.stringify(redacted)).digest("hex")}`,
  });
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const kinds: readonly string[] = [
  "profile-instructions",
  "selected-skill",
  "user-message",
  "assistant-message",
  "tool-result",
  "tool-definition",
  "tool-description",
];
const formats: readonly string[] = [
  "responses",
  "messages",
  "generate-content",
  "bedrock-converse",
  "chat-completions",
];
export function parseContributors(value: unknown): readonly RequestContributor[] | undefined {
  if (!Array.isArray(value) || value.length > 4096) return undefined;
  const result: RequestContributor[] = [];
  for (const [ordinal, candidate] of value.entries()) {
    if (
      !object(candidate) ||
      Object.keys(candidate).length !== 4 ||
      candidate["ordinal"] !== ordinal ||
      candidate["sourceId"] !== "unknown"
    )
      return undefined;
    const redacted = candidate["redacted"];
    if (
      !object(redacted) ||
      Object.keys(redacted).length !== 4 ||
      redacted["policy"] !== "structure-only-v1" ||
      redacted["content"] !== "redacted" ||
      typeof redacted["kind"] !== "string" ||
      !kinds.includes(redacted["kind"]) ||
      typeof redacted["format"] !== "string" ||
      !formats.includes(redacted["format"])
    )
      return undefined;
    const entry = requestContributor(
      redacted["kind"] as ContributorKind,
      redacted["format"] as ContributorFormat,
      ordinal,
    );
    if (candidate["checksum"] !== entry.checksum) return undefined;
    result.push(entry);
  }
  return Object.freeze(result);
}
export function withToolContributors(
  context: readonly RequestContributor[],
  format: ContributorFormat,
  definitions: readonly unknown[] | undefined,
): readonly RequestContributor[] {
  const result = [...context];
  for (const group of definitions ?? []) {
    const entries =
      format === "generate-content" && object(group) && Array.isArray(group["functionDeclarations"])
        ? group["functionDeclarations"]
        : [group];
    for (const entry of entries) {
      if (!object(entry)) continue;
      result.push(requestContributor("tool-definition", format, result.length));
      const definition =
        format === "chat-completions"
          ? entry["function"]
          : format === "bedrock-converse"
            ? entry["toolSpec"]
            : entry;
      if (object(definition) && typeof definition["description"] === "string")
        result.push(requestContributor("tool-description", format, result.length));
    }
  }
  return Object.freeze(result);
}
export function parseContributorReadback(value: unknown): ContributorReadback | undefined {
  if (
    !object(value) ||
    Object.keys(value).length !== 5 ||
    !object(value["identity"]) ||
    Object.keys(value["identity"]).length !== 3 ||
    typeof value["profileId"] !== "string" ||
    typeof value["submissionId"] !== "string" ||
    value["identity"]["sessionId"] !== value["profileId"] ||
    !["runtimeId", "historyId", "sessionId"].every(
      (key) => typeof (value["identity"] as Record<string, unknown>)[key] === "string",
    ) ||
    typeof value["status"] !== "string" ||
    !["available", "unknown", "unavailable"].includes(value["status"]) ||
    !Array.isArray(value["requests"]) ||
    value["requests"].length > 256
  )
    return undefined;
  for (const entry of value["requests"]) {
    if (
      !object(entry) ||
      Object.keys(entry).length !== 4 ||
      typeof entry["effectId"] !== "string" ||
      typeof entry["intentSequence"] !== "string" ||
      !/^(?:0|[1-9]\d{0,127})$/u.test(entry["intentSequence"]) ||
      typeof entry["status"] !== "string" ||
      !["available", "unknown", "unavailable"].includes(entry["status"]) ||
      !parseContributors(entry["contributors"])
    )
      return undefined;
    if (entry["status"] !== "available" && (entry["contributors"] as unknown[]).length !== 0)
      return undefined;
  }
  const requests = value["requests"] as Record<string, unknown>[];
  const expected = requests.some((entry) => entry["status"] === "unavailable")
    ? "unavailable"
    : requests.length === 0 || requests.some((entry) => entry["status"] === "unknown")
      ? "unknown"
      : "available";
  // An unavailable root can also mean the journal scope could not be joined.
  if (value["status"] !== expected && !(requests.length === 0 && value["status"] === "unavailable"))
    return undefined;
  if (new Set(requests.map((entry) => entry["effectId"])).size !== requests.length)
    return undefined;
  return value as unknown as ContributorReadback;
}
