import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

export const SESSION_HOME_SCHEMA_OBJECTS = Object.freeze([
  "session_home_v2",
  "session_home_profile_v2",
]);

/**
 * A session's home profile is fixed when the session first admits work, so it is stored apart
 * from the profile. A session with no row is a legacy one whose id is the profile it ran under.
 */
export function createSessionHomeSchema(database: DatabaseSync): void {
  database.exec(`CREATE TABLE session_home_v2 (
    runtime_id TEXT NOT NULL, history_id TEXT NOT NULL, session_id TEXT NOT NULL,
    home_profile_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    state_json TEXT NOT NULL,
    state_revision TEXT NOT NULL,
    PRIMARY KEY(runtime_id, history_id, session_id)
  ) STRICT;
  CREATE INDEX session_home_profile_v2 ON session_home_v2(runtime_id, history_id, home_profile_id);`);
}

/** Caller holds the journal writer transaction. The first home recorded for a session stays. */
export function recordSessionHome(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  homeProfileId: string,
): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO session_home_v2 (runtime_id, history_id, session_id, home_profile_id,
         created_at, state_json, state_revision) VALUES (?, ?, ?, ?, ?, '{"version":1}', '0')`,
    )
    .run(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      homeProfileId,
      new Date().toISOString(),
    );
}

/** The recorded home profile; a session with no row is a legacy one, resolved by the caller. */
export function readSessionHome(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): string | undefined {
  const row = database
    .prepare(
      `SELECT home_profile_id FROM session_home_v2
       WHERE runtime_id = ? AND history_id = ? AND session_id = ?`,
    )
    .get(identity.runtimeId, identity.historyId, identity.sessionId) as
    | { readonly home_profile_id: string }
    | undefined;
  return row?.home_profile_id;
}

/** The session of `profileId` that admitted work most recently, legacy self-hosted ones included. */
export function latestSessionOf(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
  profileId: string,
): string | undefined {
  const row = database
    .prepare(
      `SELECT s.session_id FROM (
         SELECT session_id FROM session_home_v2
           WHERE runtime_id = ? AND history_id = ? AND home_profile_id = ?
         UNION SELECT ?
       ) c JOIN journal_submissions s
         ON s.runtime_id = ? AND s.history_id = ? AND s.session_id = c.session_id
       ORDER BY length(s.admission_sequence) DESC, s.admission_sequence DESC LIMIT 1`,
    )
    .get(
      scope.runtimeId,
      scope.historyId,
      profileId,
      profileId,
      scope.runtimeId,
      scope.historyId,
    ) as { readonly session_id: string } | undefined;
  return row?.session_id;
}

/** The session's state JSON; `undefined` when the session has no row yet. */
export function readSessionState(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
): string | undefined {
  const row = database
    .prepare(
      `SELECT state_json FROM session_home_v2
       WHERE runtime_id = ? AND history_id = ? AND session_id = ?`,
    )
    .get(identity.runtimeId, identity.historyId, identity.sessionId) as
    | { readonly state_json: string }
    | undefined;
  return row?.state_json;
}

/**
 * Replaces the session's state, creating its row homed on `homeProfileId` when it has none. An
 * existing row keeps its home. Caller holds the journal writer transaction.
 */
export function writeSessionState(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  homeProfileId: string,
  stateJson: string,
): void {
  database
    .prepare(
      `INSERT INTO session_home_v2 (runtime_id, history_id, session_id, home_profile_id,
         created_at, state_json, state_revision) VALUES (?, ?, ?, ?, ?, ?, '1')
       ON CONFLICT(runtime_id, history_id, session_id) DO UPDATE SET
         state_json = excluded.state_json,
         state_revision = CAST(CAST(state_revision AS INTEGER) + 1 AS TEXT)`,
    )
    .run(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      homeProfileId,
      new Date().toISOString(),
      stateJson,
    );
}
