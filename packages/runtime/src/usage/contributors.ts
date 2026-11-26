import { createHash, randomUUID } from "node:crypto";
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
  readonly sourceId:
    | "unknown"
    | `conversation-v1:${string}:${string}`
    | `builtin-tool-v1:${string}`
    | `profile-instructions-snapshot-v1:${string}`
    | `selected-skill-snapshot-v1:${string}`;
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
  sourceId: RequestContributor["sourceId"] = "unknown",
): RequestContributor {
  if (
    !kinds.includes(kind) ||
    !formats.includes(format) ||
    !Number.isSafeInteger(ordinal) ||
    ordinal < 0 ||
    ordinal >= 4096 ||
    !validContributorSourceId(sourceId, kind)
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
    sourceId,
    redacted,
    checksum: `sha256:${createHash("sha256").update(JSON.stringify(redacted)).digest("hex")}`,
  });
}
const GENERATED_PROFILE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
// Syntax validation only; the private producer separately establishes generated provenance.
export function generatedConversationSourceId(
  profileId: string,
  sequence: string,
): RequestContributor["sourceId"] {
  return GENERATED_PROFILE_ID.test(profileId) && /^[1-9]\d{0,127}$/u.test(sequence)
    ? `conversation-v1:${profileId}:${sequence}`
    : "unknown";
}
function validContributorSourceId(value: unknown, kind: string): boolean {
  if (value === "unknown") return true;
  if (typeof value === "string" && value.startsWith("profile-instructions-snapshot-v1:"))
    return (
      kind === "profile-instructions" &&
      GENERATED_PROFILE_ID.test(value.slice("profile-instructions-snapshot-v1:".length))
    );
  if (typeof value === "string" && value.startsWith("selected-skill-snapshot-v1:"))
    return (
      kind === "selected-skill" &&
      GENERATED_PROFILE_ID.test(value.slice("selected-skill-snapshot-v1:".length))
    );
  if (typeof value === "string" && value.startsWith("builtin-tool-v1:"))
    return (
      ["tool-definition", "tool-description"].includes(kind) &&
      builtinToolNames.includes(value.slice("builtin-tool-v1:".length))
    );
  if (
    typeof value !== "string" ||
    value.length > 181 ||
    !["user-message", "assistant-message", "tool-result"].includes(kind)
  )
    return false;
  const parts = value.split(":");
  return (
    parts.length === 3 &&
    parts[0] === "conversation-v1" &&
    generatedConversationSourceId(parts[1] ?? "", parts[2] ?? "") === value
  );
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
export function parseContributors(
  value: unknown,
  version: 1 | 2 = 2,
): readonly RequestContributor[] | undefined {
  if (!Array.isArray(value) || value.length > 4096) return undefined;
  const result: RequestContributor[] = [];
  for (const [ordinal, candidate] of value.entries()) {
    if (
      !object(candidate) ||
      Object.keys(candidate).length !== 4 ||
      candidate["ordinal"] !== ordinal ||
      (version === 1 && candidate["sourceId"] !== "unknown")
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
    if (!validContributorSourceId(candidate["sourceId"], redacted["kind"])) return undefined;
    const entry = requestContributor(
      redacted["kind"] as ContributorKind,
      redacted["format"] as ContributorFormat,
      ordinal,
      candidate["sourceId"] as RequestContributor["sourceId"],
    );
    if (candidate["checksum"] !== entry.checksum) return undefined;
    result.push(entry);
  }
  return Object.freeze(result);
}
const builtinToolNames: readonly string[] = [
  "read",
  "edit",
  "write",
  "search",
  "workspace_search",
  "command",
  "read_skill_resource",
  "todo",
  "har",
  "ask",
  "wait",
];
const selectedSkillOrigins = new WeakMap<object, RequestContributor["sourceId"]>();
// Trusted admission registers only final immutable captures, never previews or user inputs.
export function registerSelectedSkillSnapshot<T extends object>(skill: T): T {
  if (Object.isFrozen(skill) && !selectedSkillOrigins.has(skill))
    selectedSkillOrigins.set(skill, `selected-skill-snapshot-v1:${randomUUID()}`);
  return skill;
}
export function selectedSkillSnapshotSourceId(skill: object): RequestContributor["sourceId"] {
  return selectedSkillOrigins.get(skill) ?? "unknown";
}
const builtinToolOrigins = new WeakMap<
  object,
  {
    readonly format: ContributorFormat;
    readonly sourceId: RequestContributor["sourceId"];
  }
>();
// Only trusted built-in factories register their final immutable request objects.
export function registerBuiltinToolDefinitions<T extends readonly unknown[]>(
  format: ContributorFormat,
  definitions: T,
): T {
  for (const group of definitions) {
    const entries =
      format === "generate-content" && object(group) && Array.isArray(group["functionDeclarations"])
        ? group["functionDeclarations"]
        : [group];
    for (const entry of entries) {
      if (!object(entry) || !Object.isFrozen(entry)) continue;
      const definition =
        format === "chat-completions"
          ? entry["function"]
          : format === "bedrock-converse"
            ? entry["toolSpec"]
            : entry;
      if (!object(definition) || !Object.isFrozen(definition)) continue;
      const name = Object.getOwnPropertyDescriptor(definition, "name")?.value;
      const description = Object.getOwnPropertyDescriptor(definition, "description");
      if (description && !("value" in description)) continue;
      const wrapperKey =
        format === "chat-completions"
          ? "function"
          : format === "bedrock-converse"
            ? "toolSpec"
            : undefined;
      if (wrapperKey && Object.getOwnPropertyDescriptor(entry, wrapperKey)?.value !== definition)
        continue;
      if (typeof name === "string" && builtinToolNames.includes(name))
        builtinToolOrigins.set(entry, { format, sourceId: `builtin-tool-v1:${name}` });
    }
  }
  return definitions;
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
      const origin = builtinToolOrigins.get(entry);
      const sourceId = origin?.format === format ? origin.sourceId : "unknown";
      result.push(requestContributor("tool-definition", format, result.length, sourceId));
      const definition =
        format === "chat-completions"
          ? entry["function"]
          : format === "bedrock-converse"
            ? entry["toolSpec"]
            : entry;
      if (object(definition) && typeof definition["description"] === "string")
        result.push(requestContributor("tool-description", format, result.length, sourceId));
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
  const identity = value["identity"];
  for (const entry of value["requests"]) {
    if (
      !object(entry) ||
      Object.keys(entry).length !== 4 ||
      typeof entry["effectId"] !== "string" ||
      typeof entry["intentSequence"] !== "string" ||
      !/^(?:0|[1-9]\d{0,127})$/u.test(entry["intentSequence"]) ||
      typeof entry["status"] !== "string" ||
      !["available", "unknown", "unavailable"].includes(entry["status"])
    )
      return undefined;
    const contributors = parseContributors(entry["contributors"]);
    if (
      !contributors ||
      contributors.some(
        (contributor) =>
          contributor.sourceId.startsWith("conversation-v1:") &&
          (identity["historyId"] !== "private-history-v1" ||
            contributor.sourceId.split(":")[1] !== value["profileId"]),
      )
    )
      return undefined;
    if (entry["status"] !== "available" && contributors.length !== 0) return undefined;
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
