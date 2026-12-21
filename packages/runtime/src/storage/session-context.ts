import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type {
  ContextBlock,
  ContextBlockKind,
  ContextDropResult,
} from "../../../protocol/src/session-catalog.ts";

/**
 * What a person removed from a session's future context. The records stay stored and readable; a
 * request cut only leaves them out.
 * - dropped: sequences of individually dropped records (bounded; `/clear` replaces the list).
 * - cleared: every completed record at or below this sequence, and any summary at or below it.
 * - summaryOff: a summary at or below this sequence (the turns it replaced stay out).
 */
const META_PREFIX = "context-";
const metaKey = (kind: string, identity: EventHistoryIdentity): string =>
  `${META_PREFIX}${kind}:${JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId])}`;
export const droppedKey = (identity: EventHistoryIdentity): string => metaKey("dropped", identity);
export const clearedKey = (identity: EventHistoryIdentity): string => metaKey("cleared", identity);
export const summaryOffKey = (identity: EventHistoryIdentity): string =>
  metaKey("summary-off", identity);
export const requestedAtKey = (identity: EventHistoryIdentity): string =>
  metaKey("requested-at", identity);
/** Most individually dropped records kept; past it the person clears instead. */
const MAX_DROPPED = 512;
/** The turn id a viewer sends to drop the compaction summary. */
export const SUMMARY_TURN = "checkpoint:summary";

const readMeta = (database: DatabaseSync, key: string): string | undefined =>
  (
    database.prepare("SELECT value FROM journal_meta WHERE key = ?").get(key) as
      | { readonly value: string }
      | undefined
  )?.value;
const writeMeta = (database: DatabaseSync, key: string, value: string): void => {
  database
    .prepare(
      `INSERT INTO journal_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value);
};

/**
 * Notes that `identity` sends a provider request at `nowMs` and returns when it last did, so a
 * session reopened after a restart can still be told cold. Caller holds the writer transaction.
 */
export function stampProviderRequest(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  nowMs: number | null,
): number | undefined {
  const key = requestedAtKey(identity);
  const before = Number(readMeta(database, key));
  if (nowMs !== null) writeMeta(database, key, String(nowMs));
  return Number.isFinite(before) ? before : undefined;
}

/** The sequences dropped from `identity`'s context; empty when none were. */
export function droppedContextSequences(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): readonly string[] {
  const stored = readMeta(database, droppedKey(identity));
  if (stored === undefined) return [];
  const parsed: unknown = JSON.parse(stored);
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string"))
    throw new Error("stored dropped context markers are invalid");
  return parsed as string[];
}

/** Completed records and summaries at or below `cleared`, and summaries at or below `summaryOff`, are out. */
export function contextCutPoints(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): { readonly cleared: string; readonly summaryOff: string } {
  return {
    cleared: readMeta(database, clearedKey(identity)) ?? "0",
    summaryOff: readMeta(database, summaryOffKey(identity)) ?? "0",
  };
}

/** The newest compaction summary of the session, if any: its id, covered sequence and text. */
function latestSummary(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): { readonly id: string; readonly source: string; readonly text: string } | undefined {
  const row = database
    .prepare(
      `SELECT plan_id AS id, json_extract(payload, '$.plan.sourceSequence') AS source,
         json_extract(payload, '$.text') AS text
       FROM context_checkpoints_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ?
       ORDER BY sequence DESC LIMIT 1`,
    )
    .get(identity.runtimeId, identity.historyId, identity.sessionId) as
    | { id: string; source: string; text: string }
    | undefined;
  return row;
}

/** The turns the latest checkpoint and its ancestors summarised: no request sends them again. */
function replacedSequences(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  latest: string | undefined,
): ReadonlySet<string> {
  const read = database.prepare(
    `SELECT json_extract(payload, '$.plan.sourceSequences') AS sources,
       json_extract(payload, '$.plan.parentId') AS parent
     FROM context_checkpoints_v6
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND plan_id = ?`,
  );
  const result = new Set<string>();
  const seen = new Set<string>();
  for (let id = latest; id !== undefined && !seen.has(id);) {
    seen.add(id);
    const row = read.get(identity.runtimeId, identity.historyId, identity.sessionId, id) as
      | { sources: string | null; parent: string | null }
      | undefined;
    const sources: unknown = JSON.parse(row?.sources ?? "[]");
    if (Array.isArray(sources))
      for (const source of sources) if (typeof source === "string") result.add(source);
    id = row?.parent ?? undefined;
  }
  return result;
}

interface RecordRow {
  readonly sequence: string;
  readonly submission_id: string;
  readonly kind: "user-message" | "assistant-message" | "tool-result";
  readonly content_json: string;
  readonly opaque_json: string | null;
  readonly completed: number;
}

const encoder = new TextEncoder();
const bytesOf = (text: string): number => encoder.encode(text).length;
/** Four bytes per token is a rough, provider-independent estimate; the viewer says so. */
const tokensOf = (bytes: number): number => Math.ceil(bytes / 4);
const LABEL_CHARS = 80;

const flat = (text: string): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  const chars = Array.from(line);
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}…` : line;
};

function describe(row: RecordRow): { label: string; extra: number } {
  let content: unknown;
  try {
    content = JSON.parse(row.content_json);
  } catch {
    return { label: "", extra: 0 };
  }
  if (content === null || typeof content !== "object" || Array.isArray(content))
    return { label: flat(row.content_json), extra: 0 };
  const record = content as Record<string, unknown>;
  const text = record["text"];
  if (typeof text === "string") {
    const rest = Object.entries(record).filter(([key]) => key !== "text");
    return { label: flat(text), extra: rest.length === 0 ? 0 : bytesOf(JSON.stringify(rest)) };
  }
  const named = record["name"] ?? record["tool"] ?? record["toolName"];
  return { label: typeof named === "string" ? flat(named) : flat(row.content_json), extra: 0 };
}

/** The blocks of `identity`'s conversation, oldest first, with sizes and whether each is dropped. */
export function readContextBlocks(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): readonly ContextBlock[] {
  const dropped = new Set(droppedContextSequences(database, identity));
  const { cleared, summaryOff } = contextCutPoints(database, identity);
  const rows = database
    .prepare(
      `SELECT record.sequence, record.submission_id, record.kind, record.content_json,
         record.opaque_json, submission.completed
       FROM conversation_records_v1 AS record
       JOIN conversation_submissions_v1 AS submission
         ON submission.runtime_id = record.runtime_id AND submission.history_id = record.history_id
        AND submission.session_id = record.session_id AND submission.client_id = record.client_id
        AND submission.submission_id = record.submission_id AND submission.profile_id = record.profile_id
       WHERE record.runtime_id = ? AND record.history_id = ? AND record.session_id = ?
       ORDER BY length(record.sequence), record.sequence`,
    )
    .all(identity.runtimeId, identity.historyId, identity.sessionId) as unknown as RecordRow[];
  const blocks: ContextBlock[] = [];
  const summary = latestSummary(database, identity);
  const replaced = replacedSequences(database, identity, summary?.id);
  if (summary !== undefined) {
    const bytes = bytesOf(summary.text);
    const off =
      BigInt(summary.source) <= BigInt(summaryOff) || BigInt(summary.source) <= BigInt(cleared);
    blocks.push({
      id: `summary:${summary.id}`,
      kind: "summary",
      turn: SUMMARY_TURN,
      label: flat(summary.text),
      bytes,
      tokens: tokensOf(bytes),
      droppable: !off,
      dropped: off,
    });
  }
  for (const row of rows) {
    const { label, extra } = describe(row);
    const total =
      bytesOf(row.content_json) + (row.opaque_json === null ? 0 : bytesOf(row.opaque_json));
    const kind: ContextBlockKind =
      row.kind === "user-message"
        ? "user"
        : row.kind === "assistant-message"
          ? "assistant"
          : "tool-result";
    const base = {
      turn: row.submission_id,
      droppable: row.completed === 1 && !replaced.has(row.sequence),
      dropped:
        replaced.has(row.sequence) ||
        dropped.has(row.sequence) ||
        (row.completed === 1 && BigInt(row.sequence) <= BigInt(cleared)),
    };
    const own = total - extra;
    blocks.push({ id: row.sequence, kind, label, bytes: own, tokens: tokensOf(own), ...base });
    if (extra > 0)
      blocks.push({
        id: `${row.sequence}:attachments`,
        kind: "attachments",
        label: "",
        bytes: extra,
        tokens: tokensOf(extra),
        ...base,
      });
  }
  return blocks;
}

/**
 * Removes whole completed turns from `identity`'s future context: the turn `turnId` names, the
 * compaction summary (`SUMMARY_TURN`), or with `null` everything so far, summary included. A turn is
 * the unit because a tool result without the reply that called it, or the reverse, is a history no
 * provider accepts. Caller holds the writer transaction.
 */
export function dropContext(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  turnId: string | null,
): ContextDropResult {
  const { cleared, summaryOff } = contextCutPoints(database, identity);
  if (turnId === SUMMARY_TURN) {
    const summary = latestSummary(database, identity);
    if (
      summary === undefined ||
      BigInt(summary.source) <= BigInt(summaryOff) ||
      BigInt(summary.source) <= BigInt(cleared)
    )
      return { ok: false, reason: "there is no summary left to drop" };
    writeMeta(database, summaryOffKey(identity), summary.source);
    return { ok: true, dropped: 1 };
  }
  const rows = database
    .prepare(
      `SELECT record.sequence FROM conversation_records_v1 AS record
       JOIN conversation_submissions_v1 AS submission
         ON submission.runtime_id = record.runtime_id AND submission.history_id = record.history_id
        AND submission.session_id = record.session_id AND submission.client_id = record.client_id
        AND submission.submission_id = record.submission_id AND submission.profile_id = record.profile_id
       WHERE record.runtime_id = ? AND record.history_id = ? AND record.session_id = ?
         AND submission.completed = 1 AND (? IS NULL OR record.submission_id = ?)
         AND (length(record.sequence) > length(?)
              OR (length(record.sequence) = length(?) AND record.sequence > ?))`,
    )
    .all(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      turnId,
      turnId,
      cleared,
      cleared,
      cleared,
    ) as unknown as { readonly sequence: string }[];
  const summary = turnId === null ? latestSummary(database, identity) : undefined;
  const summaryLeft =
    summary !== undefined &&
    BigInt(summary.source) > BigInt(cleared) &&
    BigInt(summary.source) > BigInt(summaryOff);
  if (rows.length === 0 && !summaryLeft)
    return {
      ok: false,
      reason:
        turnId === null
          ? "there is nothing completed to clear yet"
          : "that turn is not completed or is gone",
    };
  const kept = new Set(droppedContextSequences(database, identity));
  const before = kept.size;
  if (turnId === null) {
    // One point replaces the whole list: everything completed so far, and any summary of it.
    const highWater = (
      database
        .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
        .get() as { readonly value: string }
    ).value;
    writeMeta(database, clearedKey(identity), highWater);
    database.prepare("DELETE FROM journal_meta WHERE key = ?").run(droppedKey(identity));
    return { ok: true, dropped: rows.filter(({ sequence }) => !kept.has(sequence)).length };
  }
  for (const { sequence } of rows) kept.add(sequence);
  if (kept.size > MAX_DROPPED)
    return {
      ok: false,
      reason: "too many turns were dropped one by one; clear the context instead",
    };
  writeMeta(database, droppedKey(identity), JSON.stringify([...kept]));
  return { ok: true, dropped: kept.size - before };
}
