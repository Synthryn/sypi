import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { bumpSessionCatalogRevision } from "./session-catalog.ts";
import type {
  ContextBlock,
  ContextBlockKind,
  ContextDropResult,
  SessionDeleteResult,
} from "../../../protocol/src/session-catalog.ts";

/**
 * Sequences of the conversation records a person removed from a session's future context. The
 * records themselves stay stored and readable; a request cut only leaves them out.
 */
const DROPPED_PREFIX = "context-dropped:";
const droppedKey = (identity: EventHistoryIdentity): string =>
  `${DROPPED_PREFIX}${JSON.stringify([identity.runtimeId, identity.historyId, identity.sessionId])}`;

/** The sequences dropped from `identity`'s context; empty when none were. */
export function droppedContextSequences(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): readonly string[] {
  const row = database
    .prepare("SELECT value FROM journal_meta WHERE key = ?")
    .get(droppedKey(identity)) as { readonly value: string } | undefined;
  if (row === undefined) return [];
  const parsed: unknown = JSON.parse(row.value);
  if (!Array.isArray(parsed) || parsed.some((entry) => typeof entry !== "string"))
    throw new Error("stored dropped context markers are invalid");
  return parsed as string[];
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
      droppable: row.completed === 1,
      dropped: dropped.has(row.sequence),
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
 * Removes whole completed turns from `identity`'s future context: the turn `turnId` names, or with
 * `null` every completed one. A turn is the unit because a tool result without the reply that
 * called it, or the reverse, is a history no provider accepts. Caller holds the writer transaction.
 */
export function dropContext(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  turnId: string | null,
): ContextDropResult {
  const rows = database
    .prepare(
      `SELECT record.sequence FROM conversation_records_v1 AS record
       JOIN conversation_submissions_v1 AS submission
         ON submission.runtime_id = record.runtime_id AND submission.history_id = record.history_id
        AND submission.session_id = record.session_id AND submission.client_id = record.client_id
        AND submission.submission_id = record.submission_id AND submission.profile_id = record.profile_id
       WHERE record.runtime_id = ? AND record.history_id = ? AND record.session_id = ?
         AND submission.completed = 1 AND (? IS NULL OR record.submission_id = ?)`,
    )
    .all(identity.runtimeId, identity.historyId, identity.sessionId, turnId, turnId) as unknown as {
    readonly sequence: string;
  }[];
  if (rows.length === 0)
    return {
      ok: false,
      reason:
        turnId === null
          ? "there is nothing completed to clear yet"
          : "that turn is not completed or is gone",
    };
  const kept = new Set(droppedContextSequences(database, identity));
  const before = kept.size;
  for (const { sequence } of rows) kept.add(sequence);
  database
    .prepare(
      `INSERT INTO journal_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(droppedKey(identity), JSON.stringify([...kept]));
  return { ok: true, dropped: kept.size - before };
}

const SESSION_ADMISSIONS = `SELECT sequence FROM journal_events
  WHERE runtime_id = ? AND history_id = ? AND session_id = ?`;

/**
 * Erases one session's own stored data: its messages, requests, queue, approvals, summaries,
 * metadata and markers. Nothing shared is touched (stored originals, usage receipts, other
 * sessions, profiles). The caller refuses the session being served. Caller holds the transaction.
 */
export function purgeSession(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): SessionDeleteResult {
  const key: [string, string, string] = [
    identity.runtimeId,
    identity.historyId,
    identity.sessionId,
  ];
  const exists = database
    .prepare(
      `SELECT 1 FROM journal_submissions WHERE runtime_id = ? AND history_id = ? AND session_id = ? LIMIT 1`,
    )
    .get(...key);
  if (!exists) return { status: "not-found" };
  const run = (sql: string, ...args: (string | number)[]): void => {
    database.prepare(sql).run(...args);
  };
  const scoped = "runtime_id = ? AND history_id = ? AND session_id = ?";
  run(
    `DELETE FROM context_projections_v6 WHERE checkpoint_id IN
       (SELECT plan_id FROM context_checkpoints_v6 WHERE ${scoped})
     OR (json_valid(projection_key) AND json_extract(projection_key, '$[0]') = ?
       AND json_extract(projection_key, '$[1]') = ? AND json_extract(projection_key, '$[2]') = ?)`,
    ...key,
    ...key,
  );
  run(`DELETE FROM context_checkpoints_v6 WHERE ${scoped}`, ...key);
  run(`DELETE FROM context_attempts_v6 WHERE ${scoped}`, ...key);
  run(
    `DELETE FROM journal_approvals_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`,
    ...key,
  );
  run(
    `DELETE FROM journal_queue_events_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`,
    ...key,
  );
  run(`DELETE FROM journal_queue_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`, ...key);
  for (const table of [
    "conversation_cuts_v1",
    "conversation_records_v1",
    "conversation_submissions_v1",
    "journal_effects",
    "journal_events",
    "journal_submissions",
    "session_home_v2",
    "session_catalogue_v1",
  ])
    run(`DELETE FROM ${table} WHERE ${scoped}`, ...key);
  run(
    "DELETE FROM journal_meta WHERE key IN (?, ?)",
    droppedKey(identity),
    `fork:${identity.sessionId}`,
  );
  bumpSessionCatalogRevision(database);
  return { status: "deleted" };
}
