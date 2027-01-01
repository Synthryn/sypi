import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { PRIVATE_COMMAND } from "./shell-history.ts";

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
  createdAt: string = new Date().toISOString(),
): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO session_home_v2 (runtime_id, history_id, session_id, home_profile_id,
         created_at, state_json, state_revision) VALUES (?, ?, ?, ?, ?, '{"version":1}', '0')`,
    )
    .run(identity.runtimeId, identity.historyId, identity.sessionId, homeProfileId, createdAt);
}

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

const PROFILE_SESSIONS = `(
  SELECT session_id FROM session_home_v2
    WHERE runtime_id = ? AND history_id = ? AND home_profile_id = ?
  UNION SELECT ?
)`;

/** A folder a lookup is limited to; `unrecorded` also admits sessions that recorded no folder. */
export interface SessionFolder {
  readonly directory: string;
  readonly unrecorded: boolean;
}

/** Whether row `h`'s session is in the folder, as `[directory, directory, unrecorded]`; a null directory admits all. */
const IN_FOLDER = `(? IS NULL OR json_extract(h.state_json, '$.cwd') = ?
  OR (? = 1 AND json_extract(h.state_json, '$.cwd') IS NULL))`;

/** Whether session `h`, or `id` where it has no row, may be opened unasked: neither private nor archived. */
const offered = (id: string) => `json_extract(h.state_json, '$.private') IS NOT 1
  AND NOT EXISTS (SELECT 1 FROM session_catalogue_v1 c WHERE c.runtime_id = ? AND c.history_id = ?
    AND c.session_id = ${id} AND c.archived = 1)`;

/** The newest admission any session of `profileId` in the folder has, as `[runtime, history, profile, profile, runtime, history, ...folder]`. */
const latestAdmission = (
  only = "",
) => `SELECT s.session_id, s.admission_sequence FROM ${PROFILE_SESSIONS} c
  JOIN journal_submissions s
    ON s.runtime_id = ? AND s.history_id = ? AND s.session_id = c.session_id
  LEFT JOIN session_home_v2 h
    ON h.runtime_id = s.runtime_id AND h.history_id = s.history_id AND h.session_id = c.session_id
  WHERE ${IN_FOLDER} ${only}
  ORDER BY length(s.admission_sequence) DESC, s.admission_sequence DESC LIMIT 1`;
const LATEST_ADMISSION = latestAdmission();
const LATEST_OFFERED = latestAdmission(`AND ${offered("s.session_id")}`);

/**
 * The session of `profileId` the user was last in: the one that admitted work most recently
 * (legacy self-hosted ones included), unless a session that has admitted nothing was given its
 * own model after that admission. Never a private or an archived one: those are opened only by name.
 */
export function latestSessionOf(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
  profileId: string,
  folder: SessionFolder | null = null,
): string | undefined {
  if (
    folder !== null &&
    (typeof folder.directory !== "string" ||
      !folder.directory ||
      typeof folder.unrecorded !== "boolean")
  )
    throw new TypeError("invalid session folder");
  const inFolder = [
    folder?.directory ?? null,
    folder?.directory ?? null,
    Number(folder?.unrecorded ?? false),
  ];
  const args = [
    scope.runtimeId,
    scope.historyId,
    profileId,
    profileId,
    scope.runtimeId,
    scope.historyId,
    ...inFolder,
    scope.runtimeId,
    scope.historyId,
  ];
  const latest = database.prepare(LATEST_OFFERED).get(...args) as
    | { readonly session_id: string; readonly admission_sequence: string }
    | undefined;
  const sequence = latest?.admission_sequence ?? "0";
  const touched = database
    .prepare(
      `SELECT h.session_id FROM session_home_v2 h
       WHERE h.runtime_id = ? AND h.history_id = ? AND h.home_profile_id = ?
         AND json_extract(h.state_json, '$.model') IS NOT NULL
         AND json_extract(h.state_json, '$.since') IS NOT NULL
         AND (length(json_extract(h.state_json, '$.since')), json_extract(h.state_json, '$.since'))
           >= (length(?), ?)
         AND NOT EXISTS (SELECT 1 FROM journal_submissions s WHERE s.runtime_id = h.runtime_id
           AND s.history_id = h.history_id AND s.session_id = h.session_id)
         AND ${IN_FOLDER} AND ${offered("h.session_id")}
       ORDER BY h.created_at DESC, h.rowid DESC LIMIT 1`,
    )
    .get(
      scope.runtimeId,
      scope.historyId,
      profileId,
      sequence,
      sequence,
      ...inFolder,
      scope.runtimeId,
      scope.historyId,
    ) as { readonly session_id: string } | undefined;
  return touched?.session_id ?? latest?.session_id;
}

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
 * existing row keeps its home. The write is stamped (`since`) with the newest admission of the
 * home profile's sessions, so a session with no messages can still be told apart as the last one
 * touched. Caller holds the journal writer transaction.
 */
export function writeSessionState(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  homeProfileId: string,
  stateJson: string,
): void {
  const latest = database
    .prepare(LATEST_ADMISSION)
    .get(
      identity.runtimeId,
      identity.historyId,
      homeProfileId,
      homeProfileId,
      identity.runtimeId,
      identity.historyId,
      null,
      null,
      0,
    ) as { readonly admission_sequence: string } | undefined;
  const stamped = JSON.stringify({
    ...(JSON.parse(stateJson) as object),
    since: latest?.admission_sequence ?? "0",
  });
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
      stamped,
    );
}

/** The private sessions in the folder that hold messages or `!` commands. */
export function privateSessionsIn(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
  folder: SessionFolder,
): string[] {
  const { directory, unrecorded } = folder;
  return database
    .prepare(
      `SELECT h.session_id AS id FROM session_home_v2 h
       WHERE h.runtime_id = ? AND h.history_id = ? AND json_extract(h.state_json, '$.private') = 1
         AND ${IN_FOLDER}
         AND (EXISTS (SELECT 1 FROM journal_submissions s WHERE s.runtime_id = h.runtime_id
             AND s.history_id = h.history_id AND s.session_id = h.session_id)
           OR EXISTS (SELECT 1 FROM journal_submissions s WHERE ${PRIVATE_COMMAND}))`,
    )
    .all(scope.runtimeId, scope.historyId, directory, directory, unrecorded ? 1 : 0)
    .map((row) => String(row["id"]));
}

/** Whether the client instance sent a message in a session that works in `directory`. */
export function clientWorkedIn(
  database: DatabaseSync,
  scope: { readonly runtimeId: string; readonly historyId: string },
  clientId: string,
  directory: string,
): boolean {
  return (
    database
      .prepare(
        `SELECT 1 FROM session_home_v2 h JOIN journal_submissions s
           ON s.runtime_id = h.runtime_id AND s.history_id = h.history_id
             AND s.session_id = h.session_id AND s.client_id = ?
         WHERE h.runtime_id = ? AND h.history_id = ?
           AND json_extract(h.state_json, '$.cwd') = ? LIMIT 1`,
      )
      .get(clientId, scope.runtimeId, scope.historyId, directory) !== undefined
  );
}
