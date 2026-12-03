import type { Database } from "./types.ts";

/**
 * `journal_meta` key recording that deleting a session removed the newest event of the journal.
 * Opening accepts a newest event older than `last_sequence` only when this equals `last_sequence`;
 * any other shortfall is damage, never an assumed deletion.
 */
export const PURGED_EVENTS_KEY = "purged_through";
/** The same marker for conversation records, whose counter lives in `conversation_meta_v1`. */
export const PURGED_RECORDS_KEY = "conversation_purged_through";

/** The newest event of schema version 3 or later (admissions, queue events and approvals). */
export const NEWEST_EVENT_SQL =
  "SELECT sequence FROM (SELECT sequence FROM journal_events UNION ALL SELECT sequence FROM journal_queue_events_v3 UNION ALL SELECT sequence FROM journal_approvals_v3) ORDER BY length(sequence) DESC, sequence DESC LIMIT 1";

/**
 * The newest conversation sequence the store can show: a record or a child handoff receipt (a
 * handoff takes the next conversation sequence without writing a record).
 */
export function newestConversationSequence(database: Database): bigint {
  const hasChildren = database
    .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'journal_children_v7'")
    .get();
  const handoffs = hasChildren
    ? `UNION ALL SELECT json_extract(handoff.value, '$.sequence')
         FROM journal_children_v7, json_each(snapshot_json, '$.handoffs') AS handoff`
    : "";
  const row = database
    .prepare(
      `SELECT sequence FROM (SELECT sequence FROM conversation_records_v1 ${handoffs})
       ORDER BY length(sequence) DESC, sequence DESC LIMIT 1`,
    )
    .get() as { readonly sequence: string } | undefined;
  return BigInt(row?.sequence ?? "0");
}

/** The stored purge marker, or `undefined` when no delete ever removed the newest sequence. */
export function readPurgeMarker(database: Database, key: string): string | undefined {
  return (
    database.prepare("SELECT value FROM journal_meta WHERE key = ?").get(key) as
      | { readonly value: string }
      | undefined
  )?.value;
}
