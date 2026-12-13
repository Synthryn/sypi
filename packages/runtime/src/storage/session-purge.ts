import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { bumpSessionCatalogRevision } from "./session-catalog.ts";
import {
  NEWEST_EVENT_SQL,
  PURGED_EVENTS_KEY,
  PURGED_RECORDS_KEY,
  newestConversationSequence,
} from "./journal/purge-markers.ts";
import { clearedKey, droppedKey, requestedAtKey, summaryOffKey } from "./session-context.ts";
import type { SessionDeleteResult } from "../../../protocol/src/session-catalog.ts";

const SESSION_ADMISSIONS = `SELECT sequence FROM journal_events
  WHERE runtime_id = ? AND history_id = ? AND session_id = ?`;

/**
 * Why `identity` cannot be erased right now, or `undefined`: work another runtime sharing this
 * journal may still be doing, or an effect whose outcome is not yet recorded.
 */
function unfinishedWork(database: DatabaseSync, key: string[]): string | undefined {
  const scoped = "runtime_id = ? AND history_id = ? AND session_id = ?";
  const found = (sql: string): boolean => database.prepare(sql).get(...key) !== undefined;
  if (
    found(`SELECT 1 FROM journal_queue_v3 WHERE state IN ('queued', 'running', 'suspended')
      AND admission_sequence IN (SELECT sequence FROM journal_events WHERE ${scoped}) LIMIT 1`)
  )
    return "it still has queued, running or paused work; finish or remove that first";
  if (found(`SELECT 1 FROM journal_effects WHERE ${scoped} AND result_sequence IS NULL LIMIT 1`))
    return "an action in it has no recorded result yet";
  if (found(`SELECT 1 FROM conversation_submissions_v1 WHERE ${scoped} AND completed = 0 LIMIT 1`))
    return "a turn in it is not finished";
  if (
    found(`SELECT 1 FROM journal_children_v7
      WHERE json_extract(snapshot_json, '$.parent.identity.runtimeId') = ?
        AND json_extract(snapshot_json, '$.parent.identity.historyId') = ?
        AND json_extract(snapshot_json, '$.parent.identity.sessionId') = ?
        AND json_extract(snapshot_json, '$.lifecycle') != 'terminal' LIMIT 1`)
  )
    return "a helper agent it started is still running";
  return undefined;
}

/**
 * Erases one session's own stored data: its messages, requests, queue, approvals, summaries,
 * helper-agent records, metadata and markers. Nothing shared is touched (stored originals, usage receipts, other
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
  const busy = unfinishedWork(database, key);
  if (busy !== undefined) return { status: "refused", reason: busy };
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
  // Every helper-agent record is finished here (unfinished ones refused above).
  run(
    `DELETE FROM journal_children_v7
     WHERE json_extract(snapshot_json, '$.parent.identity.runtimeId') = ?
       AND json_extract(snapshot_json, '$.parent.identity.historyId') = ?
       AND json_extract(snapshot_json, '$.parent.identity.sessionId') = ?`,
    ...key,
  );
  run(
    "DELETE FROM journal_meta WHERE key IN (?, ?, ?, ?, ?, ?)",
    droppedKey(identity),
    requestedAtKey(identity),
    clearedKey(identity),
    summaryOffKey(identity),
    `fork:${identity.sessionId}`,
    `import:${identity.sessionId}`,
  );
  recordPurgedTail(database);
  bumpSessionCatalogRevision(database);
  return { status: "deleted" };
}

/** Writes the markers `open` needs when the delete removed the newest event or record. */
function recordPurgedTail(database: DatabaseSync): void {
  const stored = (sql: string): string => (database.prepare(sql).get() as { value: string }).value;
  const mark = (key: string, value: string): void => {
    database
      .prepare(
        "INSERT INTO journal_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  };
  const last = stored("SELECT value FROM journal_meta WHERE key = 'last_sequence'");
  const newest = (database.prepare(NEWEST_EVENT_SQL).get() as { sequence: string } | undefined)
    ?.sequence;
  if (BigInt(newest ?? "0") < BigInt(last)) mark(PURGED_EVENTS_KEY, last);
  const lastRecord = stored("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'");
  if (newestConversationSequence(database) < BigInt(lastRecord))
    mark(PURGED_RECORDS_KEY, lastRecord);
}
