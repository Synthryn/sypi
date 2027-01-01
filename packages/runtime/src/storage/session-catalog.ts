import { createHmac, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  SESSION_CATALOG_PAGE_SIZE,
  catalogIdentifier,
  catalogRecord,
  catalogSequence,
  parseSessionCatalogRow,
  parseSessionMetadata,
  prepareSessionCatalogQuery,
  prepareSessionMetadataValues,
  sessionTitleKey,
  type SessionCatalogQuery,
  type SessionCatalogRow,
  type SessionMetadata,
  type SessionMetadataResult,
} from "../../../protocol/src/session-catalog.ts";
import type { JournalSessionDiscoveryScope } from "./journal/types.ts";
import { COMMAND_SESSIONS, PRIVATE_COMMAND } from "./shell-history.ts";

export const SESSION_CATALOG_SCHEMA_OBJECTS = Object.freeze([
  "session_catalogue_v1",
  "session_catalogue_title_v1",
]);
const REVISION_KEY = "session_catalogue_revision";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const purpose = "session-catalogue-page-v1";

export interface SessionCatalogPosition {
  readonly sequenceCut: string;
  readonly revision: string;
  readonly after: {
    readonly pinned: boolean;
    readonly key: string;
    readonly sessionId: string;
  } | null;
}
export interface SessionCatalogCohort {
  readonly sql: string;
  readonly args: readonly (string | number | null)[];
  readonly sequenceCut: string;
}
class SessionCatalogChangedError extends Error {
  constructor() {
    super("session catalogue changed; refresh required");
    this.name = "SessionCatalogChangedError";
  }
}

export function createSessionCatalogSchema(database: DatabaseSync): void {
  database.exec(`CREATE TABLE session_catalogue_v1 (
    runtime_id TEXT NOT NULL, history_id TEXT NOT NULL, session_id TEXT NOT NULL,
    title TEXT, title_key TEXT NOT NULL,
    pinned INTEGER NOT NULL CHECK(pinned IN (0, 1)),
    archived INTEGER NOT NULL CHECK(archived IN (0, 1)),
    revision TEXT NOT NULL,
    PRIMARY KEY(runtime_id, history_id, session_id)
  ) STRICT;
  CREATE INDEX session_catalogue_title_v1 ON session_catalogue_v1(
    runtime_id, history_id, archived, pinned DESC, title_key COLLATE BINARY, session_id COLLATE BINARY
  );
  INSERT INTO journal_meta(key, value) VALUES ('${REVISION_KEY}', '0');`);
}
export function sessionCatalogRevision(database: DatabaseSync): string {
  const row = database.prepare("SELECT value FROM journal_meta WHERE key = ?").get(REVISION_KEY);
  if (!row || !catalogSequence(row["value"])) throw new Error("invalid session catalogue revision");
  return row["value"];
}
/** Ends every open catalogue cursor, as a session leaving the catalogue must. Caller holds the transaction. */
export function bumpSessionCatalogRevision(database: DatabaseSync): void {
  database
    .prepare("UPDATE journal_meta SET value = ? WHERE key = ?")
    .run((BigInt(sessionCatalogRevision(database)) + 1n).toString(), REVISION_KEY);
}
function checkedIdentity(identity: EventHistoryIdentity): void {
  if (![identity.runtimeId, identity.historyId, identity.sessionId].every(catalogIdentifier))
    throw new TypeError("invalid session catalogue identity");
}
function decodeTitle(value: unknown): string | null {
  if (value === null) return null;
  if (!(value instanceof Uint8Array)) throw new Error("invalid stored session title");
  return decoder.decode(value);
}
function metadata(
  row: Record<string, unknown> | undefined,
  identity: EventHistoryIdentity,
): SessionMetadata {
  if (!row) return Object.freeze({ title: null, pinned: false, archived: false, revision: "0" });
  if (
    (row["pinned"] !== 0 && row["pinned"] !== 1) ||
    (row["archived"] !== 0 && row["archived"] !== 1)
  )
    throw new Error("invalid stored session metadata");
  const value = parseSessionMetadata({
    title: decodeTitle(row["titleBytes"]),
    pinned: row["pinned"] === 1,
    archived: row["archived"] === 1,
    revision: row["revision"],
  });
  if (
    !(row["keyBytes"] instanceof Uint8Array) ||
    decoder.decode(row["keyBytes"]) !== sessionTitleKey(value.title ?? identity.sessionId)
  )
    throw new Error("invalid stored session title index");
  return value;
}
function readMetadata(database: DatabaseSync, identity: EventHistoryIdentity): SessionMetadata {
  return metadata(
    database
      .prepare(`SELECT CAST(title AS BLOB) AS titleBytes,
    CAST(title_key AS BLOB) AS keyBytes, pinned, archived, revision FROM session_catalogue_v1
    WHERE runtime_id = ? AND history_id = ? AND session_id = ?`)
      .get(identity.runtimeId, identity.historyId, identity.sessionId),
    identity,
  );
}

/** Whether the catalogue has a row for the session. */
function listed(
  database: DatabaseSync,
  scope: JournalSessionDiscoveryScope,
  { sessionId }: EventHistoryIdentity,
): boolean {
  const { runtimeId, historyId, clientId } = scope;
  return (
    database
      .prepare(`SELECT 1 FROM journal_submissions WHERE runtime_id = ? AND history_id = ?
        AND session_id = ? AND client_id = coalesce(?, client_id) LIMIT 1`)
      .get(runtimeId, historyId, sessionId, clientId) !== undefined ||
    (clientId === null &&
      database
        .prepare(`SELECT 1 FROM session_home_v2 h JOIN journal_submissions s ON ${PRIVATE_COMMAND}
          WHERE h.runtime_id = ? AND h.history_id = ? AND h.session_id = ? LIMIT 1`)
        .get(runtimeId, historyId, sessionId) !== undefined)
  );
}

export function getSessionMetadata(
  database: DatabaseSync,
  scope: JournalSessionDiscoveryScope,
  identity: EventHistoryIdentity,
): SessionMetadata | null {
  checkedIdentity(identity);
  if (identity.runtimeId !== scope.runtimeId || identity.historyId !== scope.historyId)
    throw new TypeError("invalid session metadata target");
  if (!listed(database, scope, identity)) return null;
  const value = readMetadata(database, identity);
  if (BigInt(value.revision) > BigInt(sessionCatalogRevision(database)))
    throw new Error("invalid session metadata revision");
  return value;
}

/** Caller holds the journal writer transaction; these flags never alter execution or retention. */
export function updateSessionMetadata(
  database: DatabaseSync,
  scope: JournalSessionDiscoveryScope,
  identity: EventHistoryIdentity,
  expectedRevision: string,
  unverifiedValues: unknown,
): SessionMetadataResult {
  checkedIdentity(identity);
  if (
    identity.runtimeId !== scope.runtimeId ||
    identity.historyId !== scope.historyId ||
    !catalogSequence(expectedRevision)
  )
    throw new TypeError("invalid session metadata target");
  const values = prepareSessionMetadataValues(unverifiedValues);
  if (!listed(database, scope, identity)) return { status: "not-found" };
  const current = readMetadata(database, identity);
  const revision = sessionCatalogRevision(database);
  if (BigInt(current.revision) > BigInt(revision))
    throw new Error("invalid session metadata revision");
  if (current.revision !== expectedRevision) return { status: "conflict", metadata: current };
  if (
    current.title === values.title &&
    current.pinned === values.pinned &&
    current.archived === values.archived
  )
    return { status: "unchanged", metadata: current };
  const next = (BigInt(revision) + 1n).toString();
  if (!catalogSequence(next)) throw new RangeError("session metadata revision limit exceeded");
  database
    .prepare(`INSERT INTO session_catalogue_v1(runtime_id, history_id, session_id, title, title_key, pinned, archived, revision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(runtime_id, history_id, session_id) DO UPDATE SET
      title = excluded.title, title_key = excluded.title_key, pinned = excluded.pinned,
      archived = excluded.archived, revision = excluded.revision`)
    .run(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      values.title,
      sessionTitleKey(values.title ?? identity.sessionId),
      Number(values.pinned),
      Number(values.archived),
      next,
    );
  if (
    database.prepare("UPDATE journal_meta SET value = ? WHERE key = ?").run(next, REVISION_KEY)
      .changes !== 1
  )
    throw new Error("session catalogue revision unavailable");
  return { status: "updated", metadata: Object.freeze({ ...values, revision: next }) };
}

function cursorBinding(
  scope: JournalSessionDiscoveryScope,
  query: SessionCatalogQuery,
  folder: string | null,
): string {
  return JSON.stringify([
    folder,
    scope.runtimeId,
    scope.historyId,
    scope.clientId,
    query.title,
    query.profileId,
    query.recovery,
    query.view,
    query.pinnedOnly,
    query.order,
  ]);
}
export function signSessionCatalogCursor(
  scope: JournalSessionDiscoveryScope,
  query: SessionCatalogQuery,
  folder: string | null,
  position: SessionCatalogPosition,
  key: Uint8Array,
): string {
  const payload = Buffer.from(
    JSON.stringify({ purpose, binding: cursorBinding(scope, query, folder), ...position }),
  ).toString("base64url");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("base64url")}`;
}
const invalidCatalogCursor = () => new TypeError("invalid session catalogue cursor");

export function readSessionCatalogCursor(
  cursor: string,
  scope: JournalSessionDiscoveryScope,
  query: SessionCatalogQuery,
  folder: string | null,
  key: Uint8Array,
): SessionCatalogPosition {
  if (
    typeof cursor !== "string" ||
    cursor.length > 16384 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/u.test(cursor)
  )
    throw invalidCatalogCursor();
  const [payload, signature] = cursor.split(".");
  if (!payload || !signature) throw invalidCatalogCursor();
  const actual = Buffer.from(signature, "base64url");
  const expected = createHmac("sha256", key).update(payload).digest();
  if (
    actual.length !== expected.length ||
    actual.toString("base64url") !== signature ||
    !timingSafeEqual(actual, expected)
  )
    throw invalidCatalogCursor();
  const bytes = Buffer.from(payload, "base64url");
  if (bytes.toString("base64url") !== payload) throw invalidCatalogCursor();
  let value: unknown;
  try {
    value = JSON.parse(decoder.decode(bytes));
  } catch {
    throw invalidCatalogCursor();
  }
  if (
    !catalogRecord(value, ["purpose", "binding", "sequenceCut", "revision", "after"]) ||
    value["purpose"] !== purpose ||
    value["binding"] !== cursorBinding(scope, query, folder) ||
    !catalogSequence(value["sequenceCut"]) ||
    !catalogSequence(value["revision"])
  )
    throw invalidCatalogCursor();
  const after = value["after"];
  if (
    after !== null &&
    (!catalogRecord(after, ["pinned", "key", "sessionId"]) ||
      typeof after["pinned"] !== "boolean" ||
      !catalogIdentifier(after["sessionId"]) ||
      typeof after["key"] !== "string" ||
      Buffer.byteLength(after["key"]) > 4096 ||
      (query.order === "recent" && (!catalogSequence(after["key"]) || after["key"] === "0")))
  )
    throw invalidCatalogCursor();
  return {
    sequenceCut: value["sequenceCut"],
    revision: value["revision"],
    after:
      after === null
        ? null
        : {
            pinned: after["pinned"] as boolean,
            key: after["key"] as string,
            sessionId: after["sessionId"] as string,
          },
  };
}

function validSqlMetadata(...values: unknown[]): number {
  const [sessionBytes, titleBytes, keyBytes, pinned, archived, revision] = values;
  try {
    if (!(sessionBytes instanceof Uint8Array)) return 0;
    const sessionId = decoder.decode(sessionBytes);
    if (!catalogIdentifier(sessionId)) return 0;
    metadata(
      { titleBytes, keyBytes, pinned, archived, revision },
      { runtimeId: "validation", historyId: "validation", sessionId },
    );
    return 1;
  } catch {
    return 0;
  }
}
const startedAtOf = (iso: string): number | null => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};
/** User and assistant message counts for one page of sessions; tool records are not messages. */
function pageMessageCounts(
  database: DatabaseSync,
  scope: JournalSessionDiscoveryScope,
  sessionIds: readonly unknown[],
): ReadonlyMap<unknown, unknown> {
  if (sessionIds.length === 0) return new Map();
  const counted = database
    .prepare(`SELECT session_id, count(*) AS messages FROM conversation_records_v1
    WHERE runtime_id = ? AND history_id = ? AND session_id IN (${sessionIds.map(() => "?").join(", ")})
      AND kind IN ('user-message', 'assistant-message') GROUP BY session_id`)
    .all(scope.runtimeId, scope.historyId, ...(sessionIds as string[]));
  return new Map(counted.map((row) => [row["session_id"], row["messages"]]));
}
export function querySessionCatalog(
  database: DatabaseSync,
  scope: JournalSessionDiscoveryScope,
  unverifiedQuery: SessionCatalogQuery,
  cohort: SessionCatalogCohort,
  position: SessionCatalogPosition | null,
  folder: string | null = null,
): {
  readonly sequenceCut: string;
  readonly revision: string;
  readonly sessions: readonly SessionCatalogRow[];
} {
  if (folder !== null && (typeof folder !== "string" || !folder))
    throw new TypeError("invalid session catalogue folder");
  const query = prepareSessionCatalogQuery(unverifiedQuery);
  const revision = sessionCatalogRevision(database);
  if (
    position !== null &&
    (position.revision !== revision || position.sequenceCut !== cohort.sequenceCut)
  )
    throw new SessionCatalogChangedError();
  database.function(
    "sypi_session_catalog_valid_v1",
    { deterministic: true, varargs: true },
    validSqlMetadata,
  );
  database.function("sypi_session_catalog_key_v1", { deterministic: true }, (value) => {
    if (typeof value !== "string") throw new Error("invalid session title identity");
    return sessionTitleKey(value);
  });
  const invalid = database
    .prepare(`SELECT 1 FROM session_catalogue_v1 WHERE runtime_id = ? AND history_id = ? AND
    (sypi_session_catalog_valid_v1(CAST(session_id AS BLOB), CAST(title AS BLOB), CAST(title_key AS BLOB), pinned, archived, revision) <> 1
    OR (length(revision), revision COLLATE BINARY) > (?, ?)) LIMIT 1`)
    .get(scope.runtimeId, scope.historyId, revision.length, revision);
  if (invalid) throw new Error("invalid session catalogue metadata");
  const after = position?.after ?? null;
  const orderedAfter =
    query.order === "title"
      ? "(title_key COLLATE BINARY > ? COLLATE BINARY OR (title_key COLLATE BINARY = ? COLLATE BINARY AND session_id COLLATE BINARY > ? COLLATE BINARY))"
      : "((length(admission_sequence), admission_sequence COLLATE BINARY) < (?, ?) OR (admission_sequence = ? AND session_id COLLATE BINARY > ? COLLATE BINARY))";
  const order =
    query.order === "title"
      ? "title_key COLLATE BINARY ASC"
      : "length(admission_sequence) DESC, admission_sequence COLLATE BINARY DESC";
  const afterArgs =
    query.order === "title"
      ? [after?.key ?? "", after?.key ?? "", after?.sessionId ?? ""]
      : [after?.key.length ?? 0, after?.key ?? "", after?.key ?? "", after?.sessionId ?? ""];
  // A command is no client's message, so a catalogue of one client's sessions has none of these.
  const commands = scope.clientId === null;
  const cut = [cohort.sequenceCut.length, cohort.sequenceCut];
  const rows = database
    .prepare(`${cohort.sql}, saved AS (
    SELECT session_id, submission_id, admission_sequence, profile_id, recovery FROM metadata
    ${commands ? `UNION ALL ${COMMAND_SESSIONS}` : ""}
  ), catalogued AS MATERIALIZED (
    SELECT metadata.*, catalogue.title, coalesce(catalogue.title_key, sypi_session_catalog_key_v1(metadata.session_id)) AS title_key,
      coalesce(catalogue.pinned, 0) AS pinned, coalesce(catalogue.archived, 0) AS archived,
      coalesce(catalogue.revision, '0') AS metadata_revision,
      home.created_at AS started_at, json_extract(home.state_json, '$.cwd') AS cwd,
      json_extract(home.state_json, '$.private') AS private
    FROM saved AS metadata LEFT JOIN session_catalogue_v1 AS catalogue
      ON catalogue.runtime_id = ? AND catalogue.history_id = ? AND catalogue.session_id = metadata.session_id
    LEFT JOIN session_home_v2 AS home
      ON home.runtime_id = ? AND home.history_id = ? AND home.session_id = metadata.session_id
  ) SELECT session_id, submission_id, admission_sequence, profile_id, recovery,
    title, pinned, archived, metadata_revision, started_at, cwd, private FROM catalogued
    WHERE (? IS NULL OR cwd = ? OR cwd IS NULL) AND instr(title_key, ?) > 0 AND (? IS NULL OR profile_id COLLATE BINARY = ? COLLATE BINARY)
      AND (? IS NULL OR recovery = ?) AND (? = 'all' OR archived = ?)
      AND (? = 0 OR pinned = 1)
      AND (? IS NULL OR pinned < ? OR (pinned = ? AND ${orderedAfter}))
    ORDER BY pinned DESC, ${order}, session_id COLLATE BINARY ASC LIMIT ${SESSION_CATALOG_PAGE_SIZE + 1}`)
    .all(
      ...cohort.args,
      ...(commands ? [...cut, scope.runtimeId, scope.historyId, ...cut] : []),
      scope.runtimeId,
      scope.historyId,
      scope.runtimeId,
      scope.historyId,
      folder,
      folder,
      sessionTitleKey(query.title),
      query.profileId,
      query.profileId,
      query.recovery,
      query.recovery,
      query.view,
      query.view === "archived" ? 1 : 0,
      Number(query.pinnedOnly),
      after === null ? null : 1,
      Number(after?.pinned ?? false),
      Number(after?.pinned ?? false),
      ...afterArgs,
    );
  const messages = pageMessageCounts(
    database,
    scope,
    rows.map((row) => row["session_id"]),
  );
  return {
    sequenceCut: cohort.sequenceCut,
    revision,
    sessions: rows.map((row) =>
      parseSessionCatalogRow({
        identity: {
          runtimeId: scope.runtimeId,
          historyId: scope.historyId,
          sessionId: row["session_id"],
        },
        submissionId: row["submission_id"],
        admissionSequence: row["admission_sequence"],
        profileId: row["profile_id"],
        recovery: row["recovery"],
        metadata: {
          title: row["title"],
          pinned: row["pinned"] === 1,
          archived: row["archived"] === 1,
          revision: row["metadata_revision"],
        },
        startedAt: typeof row["started_at"] === "string" ? startedAtOf(row["started_at"]) : null,
        messages: messages.get(row["session_id"]) ?? 0,
        workspace: typeof row["cwd"] === "string" ? row["cwd"] : null,
        ...(row["private"] === 1 ? { private: true } : {}),
      }),
    ),
  };
}
