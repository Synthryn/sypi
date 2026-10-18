import type { JournalSessionDiscoveryScope } from "./journal-worker.ts";

export interface ConversationSearchHit {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly profileId: string;
  readonly admissionSequence: string;
  readonly messageSequence: string;
  readonly kind: "user-message" | "assistant-message";
  readonly excerpt: string;
  readonly excerptTruncated: boolean;
}

export interface ConversationSearchPage {
  readonly scope: JournalSessionDiscoveryScope;
  readonly query: string;
  readonly hits: readonly ConversationSearchHit[];
  readonly cursor: string;
  readonly nextCursor?: string;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function faithfulIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    utf8Decoder.decode(utf8Encoder.encode(value)) === value
  );
}

export function isConversationSearchQuery(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.includes("\0")) return false;
  const bytes = utf8Encoder.encode(value);
  return (
    bytes.length > 0 &&
    bytes.length <= 256 &&
    utf8Decoder.decode(bytes) === value &&
    value.trim().length > 0
  );
}

export function parseConversationSearchHits(
  value: unknown,
): readonly ConversationSearchHit[] | undefined {
  if (!Array.isArray(value) || value.length > 9) return undefined;
  const hits: ConversationSearchHit[] = [];
  const identities = new Set<string>();
  let previousSequence: bigint | undefined;
  for (const candidate of value) {
    if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate))
      return undefined;
    const row = candidate as Record<string, unknown>;
    const keys = [
      "sessionId",
      "submissionId",
      "profileId",
      "admissionSequence",
      "messageSequence",
      "kind",
      "excerpt",
      "excerptTruncated",
    ];
    if (
      Object.keys(row).length !== keys.length ||
      !keys.every((key) => Object.hasOwn(row, key)) ||
      !faithfulIdentifier(row["sessionId"]) ||
      !faithfulIdentifier(row["submissionId"]) ||
      !faithfulIdentifier(row["profileId"]) ||
      typeof row["admissionSequence"] !== "string" ||
      !/^[1-9]\d{0,127}$/u.test(row["admissionSequence"]) ||
      typeof row["messageSequence"] !== "string" ||
      !/^[1-9]\d{0,127}$/u.test(row["messageSequence"]) ||
      (row["kind"] !== "user-message" && row["kind"] !== "assistant-message") ||
      typeof row["excerpt"] !== "string" ||
      row["excerpt"].length === 0 ||
      row["excerpt"].length > 480 ||
      typeof row["excerptTruncated"] !== "boolean"
    )
      return undefined;
    const excerptBytes = utf8Encoder.encode(row["excerpt"]);
    if (
      excerptBytes.length > 960 ||
      utf8Decoder.decode(excerptBytes) !== row["excerpt"] ||
      Array.from(row["excerpt"]).length > 240
    )
      return undefined;
    const sequence = BigInt(row["messageSequence"]);
    if (previousSequence !== undefined && sequence >= previousSequence) return undefined;
    const identity = `${row["sessionId"]}\0${row["submissionId"]}\0${row["messageSequence"]}`;
    if (identities.has(identity)) return undefined;
    identities.add(identity);
    previousSequence = sequence;
    hits.push(
      Object.freeze({
        sessionId: row["sessionId"],
        submissionId: row["submissionId"],
        profileId: row["profileId"],
        admissionSequence: row["admissionSequence"],
        messageSequence: row["messageSequence"],
        kind: row["kind"],
        excerpt: row["excerpt"],
        excerptTruncated: row["excerptTruncated"],
      }),
    );
  }
  return Object.freeze(hits);
}
