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
const CHILDREN_OF = `FROM journal_children_v7
  WHERE json_extract(snapshot_json, '$.parent.identity.runtimeId') = ?
    AND json_extract(snapshot_json, '$.parent.identity.historyId') = ?
    AND json_extract(snapshot_json, '$.parent.identity.sessionId') = ?`;
const SESSION_APPROVALS = `SELECT approval_id FROM journal_approvals_v3
  WHERE admission_sequence IN (${SESSION_ADMISSIONS})`;

type SessionKey = [string, string, string];

/** A `!` command is journaled apart from the chat; its history id is what ties it to the chat. */
export const shellHistoryId = (sessionId: string): string => `user-shell:${sessionId}`;

/** The session and, after it, the helper agents it or its helpers started. */
function ownedSessions(database: DatabaseSync, key: SessionKey): SessionKey[] {
  const owned = [key];
  const children = database.prepare(
    `SELECT DISTINCT json_extract(snapshot_json, '$.child.identity.sessionId') AS id ${CHILDREN_OF}`,
  );
  for (const parent of owned)
    for (const row of children.all(...parent))
      owned.push([parent[0], parent[1], String(row["id"])]);
  return owned;
}

/** Every private session and the helper agents it or its helpers started, each with that session's id. */
export function privateSessions(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
): { readonly id: string; readonly owner: string }[] {
  return database
    .prepare(
      `SELECT session_id AS id FROM session_home_v2
       WHERE runtime_id = ? AND history_id = ? AND json_extract(state_json, '$.private') = 1`,
    )
    .all(scope.runtimeId, scope.historyId)
    .flatMap((row) => {
      const owner = String(row["id"]);
      return ownedSessions(database, [scope.runtimeId, scope.historyId, owner]).map(([, , id]) => ({
        id,
        owner,
      }));
    });
}

const SCOPED = "runtime_id = ? AND history_id = ? AND session_id = ?";

/** Whether an action of this session may still change something without a record of it. */
function unrecordedEffect(database: DatabaseSync, key: SessionKey): boolean {
  return (
    database
      .prepare(`SELECT 1 FROM journal_effects AS effect WHERE ${SCOPED} AND result_sequence IS NULL
        AND NOT EXISTS (SELECT 1 FROM conversation_submissions_v1 AS turn
          WHERE turn.runtime_id = effect.runtime_id AND turn.history_id = effect.history_id
            AND turn.session_id = effect.session_id AND turn.client_id = effect.client_id
            AND turn.submission_id = effect.submission_id AND turn.completed = 1) LIMIT 1`)
      .get(...key) !== undefined
  );
}

/**
 * Why `identity` cannot be erased right now, or `undefined`: work another runtime sharing this
 * journal may still be doing, or an effect whose outcome is not yet recorded.
 */
function unfinishedWork(database: DatabaseSync, key: SessionKey): string | undefined {
  const found = (sql: string): boolean => database.prepare(sql).get(...key) !== undefined;
  if (
    found(`SELECT 1 FROM journal_queue_v3 WHERE state IN ('queued', 'running', 'suspended')
      AND admission_sequence IN (SELECT sequence FROM journal_events WHERE ${SCOPED}) LIMIT 1`)
  )
    return "it still has queued, running or paused work; finish or remove that first";
  if (unrecordedEffect(database, key)) return "an action in it has no recorded result yet";
  if (found(`SELECT 1 FROM conversation_submissions_v1 WHERE ${SCOPED} AND completed = 0 LIMIT 1`))
    return "a turn in it is not finished";
  if (
    found(
      `SELECT 1 ${CHILDREN_OF} AND json_extract(snapshot_json, '$.lifecycle') != 'terminal' LIMIT 1`,
    )
  )
    return "a helper agent it started is still running";
  return undefined;
}

/**
 * Erases one session's own stored data: its messages, requests, queue, approvals, summaries,
 * helper-agent records, metadata and markers. The caller refuses the session being served. Caller
 * holds the transaction.
 *
 * Kept, because they are not this session's own or cannot be tied to it:
 * - a permission it gave that is still active: the person chose a standing rule, and matching it
 *   needs its program, arguments and folder (its receipt is not needed and is erased);
 * - package permission receipts, which have no journal approval: they name a package, capability
 *   and target, never command arguments;
 * - MCP server launch and MCP context records, journaled under ids that name no chat;
 * - usage receipts, other sessions and profiles.
 *
 * `erased` collects the sessions removed, whose files the caller then deletes.
 */
export function purgeSession(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  erased: EventHistoryIdentity[] = [],
): SessionDeleteResult {
  const key: SessionKey = [identity.runtimeId, identity.historyId, identity.sessionId];
  const shellHistory = shellHistoryId(identity.sessionId);
  const shells = database
    .prepare(
      "SELECT DISTINCT session_id AS id FROM journal_submissions WHERE runtime_id = ? AND history_id = ?",
    )
    .all(identity.runtimeId, shellHistory)
    .map((row): SessionKey => [identity.runtimeId, shellHistory, String(row["id"])]);
  const exists = database
    .prepare(`SELECT 1 FROM journal_submissions WHERE ${SCOPED} LIMIT 1`)
    .get(...key);
  if (!exists && shells.length === 0) {
    // One that was opened and never used recorded its folder and model.
    run(database, `DELETE FROM session_home_v2 WHERE ${SCOPED}`, ...key);
    return { status: "not-found" };
  }
  const busy = unfinishedWork(database, key);
  if (busy !== undefined) return { status: "refused", reason: busy };
  const others = [...ownedSessions(database, key).slice(1), ...shells];
  // A failed helper or shell command keeps an unfinished turn for good, so only unrecorded effects
  // block on those.
  if (others.some((other) => unrecordedEffect(database, other)))
    return { status: "refused", reason: "an action in it has no recorded result yet" };
  for (const owned of [key, ...others]) {
    eraseRows(database, owned);
    erased.push({ runtimeId: owned[0], historyId: owned[1], sessionId: owned[2] });
  }
  run(
    database,
    "DELETE FROM journal_meta WHERE key IN (?, ?)",
    `fork:${identity.sessionId}`,
    `import:${identity.sessionId}`,
  );
  recordPurgedTail(database);
  bumpSessionCatalogRevision(database);
  return { status: "deleted" };
}

function run(database: DatabaseSync, sql: string, ...args: string[]): void {
  database.prepare(sql).run(...args);
}

function eraseRows(database: DatabaseSync, key: SessionKey): void {
  const identity = { runtimeId: key[0], historyId: key[1], sessionId: key[2] };
  run(
    database,
    `DELETE FROM context_projections_v6 WHERE checkpoint_id IN
       (SELECT plan_id FROM context_checkpoints_v6 WHERE ${SCOPED})
     OR (json_valid(projection_key) AND json_extract(projection_key, '$[0]') = ?
       AND json_extract(projection_key, '$[1]') = ? AND json_extract(projection_key, '$[2]') = ?)`,
    ...key,
    ...key,
  );
  run(database, `DELETE FROM context_checkpoints_v6 WHERE ${SCOPED}`, ...key);
  run(database, `DELETE FROM context_attempts_v6 WHERE ${SCOPED}`, ...key);
  // Before the journal approvals, which are what ties a decision to this session.
  run(
    database,
    `DELETE FROM authority_grants_v4 WHERE json_extract(record_json, '$.status') = 'revoked'
       AND id IN (SELECT json_extract(receipt_json, '$.grant.id') FROM authority_consents_v4
         WHERE approval_id IN (${SESSION_APPROVALS}))`,
    ...key,
  );
  for (const table of ["authority_consents_v4", "authority_pending_v4"])
    run(database, `DELETE FROM ${table} WHERE approval_id IN (${SESSION_APPROVALS})`, ...key);
  run(
    database,
    `DELETE FROM journal_approvals_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`,
    ...key,
  );
  run(
    database,
    `DELETE FROM journal_queue_events_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`,
    ...key,
  );
  run(
    database,
    `DELETE FROM journal_queue_v3 WHERE admission_sequence IN (${SESSION_ADMISSIONS})`,
    ...key,
  );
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
    run(database, `DELETE FROM ${table} WHERE ${SCOPED}`, ...key);
  // Every helper-agent record is finished here (unfinished ones refused above).
  run(database, `DELETE ${CHILDREN_OF}`, ...key);
  run(
    database,
    "DELETE FROM journal_meta WHERE key IN (?, ?, ?, ?)",
    droppedKey(identity),
    requestedAtKey(identity),
    clearedKey(identity),
    summaryOffKey(identity),
  );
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
