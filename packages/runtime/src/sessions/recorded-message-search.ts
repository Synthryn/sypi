import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  isConversationSearchQuery,
  parseConversationSearchHits,
} from "../storage/conversation-search.ts";

export interface RecordedMessageSearchHit {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly profileId: string;
  readonly admissionSequence: string;
  readonly messageSequence: string;
  readonly kind: "user-message" | "assistant-message";
  readonly excerpt: string;
  readonly excerptTruncated: boolean;
}

export interface RecordedMessageSearchPage {
  readonly scope: Pick<EventHistoryIdentity, "runtimeId" | "historyId">;
  readonly query: string;
  readonly hits: readonly RecordedMessageSearchHit[];
  readonly cursor: string;
  readonly nextCursor: string | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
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

export function parseRecordedMessageSearchPage(
  value: unknown,
): RecordedMessageSearchPage | undefined {
  if (!record(value) || !exactKeys(value, ["scope", "query", "hits", "cursor", "nextCursor"]))
    return undefined;
  const rawScope = value["scope"];
  const query = value["query"];
  const rawHits = value["hits"];
  const current = value["cursor"];
  const next = value["nextCursor"];
  if (!record(rawScope) || !exactKeys(rawScope, ["runtimeId", "historyId"])) return undefined;
  const runtimeId = rawScope["runtimeId"];
  const historyId = rawScope["historyId"];
  if (
    !identifier(runtimeId) ||
    !identifier(historyId) ||
    !isConversationSearchQuery(query) ||
    !Array.isArray(rawHits) ||
    rawHits.length > 8 ||
    !cursor(current) ||
    (next !== null && !cursor(next)) ||
    next === current ||
    (rawHits.length < 8 && next !== null)
  )
    return undefined;

  const internalHits: Record<string, unknown>[] = [];
  for (const raw of rawHits) {
    if (
      !record(raw) ||
      !exactKeys(raw, [
        "identity",
        "submissionId",
        "profileId",
        "admissionSequence",
        "messageSequence",
        "kind",
        "excerpt",
        "excerptTruncated",
      ])
    )
      return undefined;
    const identity = raw["identity"];
    const excerpt = raw["excerpt"];
    if (
      !record(identity) ||
      !exactKeys(identity, ["runtimeId", "historyId", "sessionId"]) ||
      identity["runtimeId"] !== runtimeId ||
      identity["historyId"] !== historyId ||
      typeof excerpt !== "string" ||
      excerpt.length === 0
    )
      return undefined;
    internalHits.push({
      sessionId: identity["sessionId"],
      submissionId: raw["submissionId"],
      profileId: raw["profileId"],
      admissionSequence: raw["admissionSequence"],
      messageSequence: raw["messageSequence"],
      kind: raw["kind"],
      excerpt: raw["excerpt"],
      excerptTruncated: raw["excerptTruncated"],
    });
  }

  const hits = parseConversationSearchHits(internalHits);
  if (!hits || hits.length !== rawHits.length) return undefined;
  return {
    scope: { runtimeId, historyId },
    query,
    hits: hits.map((hit) => ({
      identity: {
        runtimeId,
        historyId,
        sessionId: hit.sessionId,
      },
      submissionId: hit.submissionId,
      profileId: hit.profileId,
      admissionSequence: hit.admissionSequence,
      messageSequence: hit.messageSequence,
      kind: hit.kind,
      excerpt: hit.excerpt,
      excerptTruncated: hit.excerptTruncated,
    })),
    cursor: current,
    nextCursor: next,
  };
}
