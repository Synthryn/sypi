import { createSessionHomeSchema } from "../session-home.ts";
import { createSessionCatalogSchema } from "../session-catalog.ts";
import { createChildSchema } from "../child-work.ts";
import { createCompactionSchema } from "../compaction-schema.ts";
import { createGrantSchema, createGrantSettingsSchema } from "../../permissions/grants.ts";
import { MAX_SEQUENCE_DIGITS, transaction, validSequence } from "./events.ts";
import { MAX_CONVERSATION_RECORDS } from "./conversation-records.ts";
import {
  PURGED_RECORDS_KEY,
  newestConversationSequence,
  readPurgeMarker,
} from "./purge-markers.ts";
import { type Database } from "./types.ts";

/** Oldest SQLite with the fix for the WAL-reset corruption bug (sqlite.org/wal.html#walresetbug). */
export const MINIMUM_SQLITE_VERSION = "3.51.3";

export function supportsSqlite(version: string): boolean {
  return version.localeCompare(MINIMUM_SQLITE_VERSION, "en", { numeric: true }) >= 0;
}

export const FORMAT = "journal-candidate-v1";

const INDEXED_FORMAT = "journal-candidate-v2-indexed";

const QUEUE_FORMAT = "journal-candidate-v3-queue";

const AUTHORITY_FORMAT = "journal-candidate-v4-authority";

const SETTINGS_FORMAT = "journal-candidate-v5-profile-settings";

const COMPACTION_FORMAT = "journal-candidate-v6-context";

const CHILD_FORMAT = "journal-candidate-v7-child-work";

const CONVERSATION_FORMAT = "conversation-records-v1";

const CATALOG_FORMAT = "journal-candidate-v8-session-catalogue";

const HISTORY_FORMAT = "journal-candidate-v9-history-paging";

const DISPATCH_FORMAT = "journal-candidate-v10-dispatch-evidence";

const SESSION_HOME_FORMAT = "journal-candidate-v11-session-home";

export const JOURNAL_SCHEMA_VERSION = 11;

export const QUEUE_DISPATCH_INDEX = "journal_queue_events_dispatch_v10";

export const EFFECT_DISPATCH_INDEX = "journal_effects_dispatch_v10";

export const HISTORY_INDEX = "conversation_records_display_sequence_v9";

export const HISTORY_ANCHOR_INDEX = "conversation_records_display_anchor_v9";

export const LATEST_ADMISSION_INDEX = "journal_submissions_session_latest_v1";

/** Reuse journal_meta's format gate: binary rollback never authorizes a store downgrade. */
export function assertJournalSchemaVersion(
  format: unknown,
  supported = JOURNAL_SCHEMA_VERSION,
): number {
  const version =
    format === FORMAT
      ? 1
      : format === INDEXED_FORMAT
        ? 2
        : format === QUEUE_FORMAT
          ? 3
          : format === AUTHORITY_FORMAT
            ? 4
            : format === SETTINGS_FORMAT
              ? 5
              : format === COMPACTION_FORMAT
                ? 6
                : format === CHILD_FORMAT
                  ? 7
                  : format === CATALOG_FORMAT
                    ? 8
                    : format === HISTORY_FORMAT
                      ? 9
                      : format === DISPATCH_FORMAT
                        ? 10
                        : format === SESSION_HOME_FORMAT
                          ? 11
                          : undefined;
  if (version === undefined || version > supported)
    throw new Error(
      `unsupported SQLite journal format ${String(format)}; binary supports version ${supported}; refusing downgrade`,
    );
  return version;
}

export function upgradeJournalSchema(database: Database): void {
  transaction(database, () => {
    const row = database.prepare("SELECT value FROM journal_meta WHERE key = 'format'").get() as
      | { value: string }
      | undefined;
    const version = assertJournalSchemaVersion(row?.value);
    if (version === JOURNAL_SCHEMA_VERSION) return;
    if (version === 1)
      database.exec(`CREATE INDEX ${LATEST_ADMISSION_INDEX} ON journal_submissions(
      runtime_id, history_id, client_id, session_id,
      length(admission_sequence) DESC, admission_sequence DESC
    )`);
    if (version < 3) {
      database.exec(`
      CREATE TABLE journal_queue_v3 (
        admission_sequence TEXT PRIMARY KEY,
        enqueue_json TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('queued','running','removed','suspended','completed','failed','cancelled')),
        version TEXT NOT NULL,
        terminal_sequence TEXT,
        FOREIGN KEY(admission_sequence) REFERENCES journal_events(sequence)
      ) STRICT;
      CREATE TABLE journal_queue_events_v3 (
        sequence TEXT PRIMARY KEY,
        admission_sequence TEXT NOT NULL,
        state TEXT NOT NULL,
        FOREIGN KEY(admission_sequence) REFERENCES journal_queue_v3(admission_sequence)
      ) STRICT;
      CREATE TABLE journal_approvals_v3 (
        admission_sequence TEXT NOT NULL,
        approval_id TEXT NOT NULL,
        target_digest TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('approved','denied','cancelled')),
        sequence TEXT NOT NULL UNIQUE,
        PRIMARY KEY(admission_sequence, approval_id),
        FOREIGN KEY(admission_sequence) REFERENCES journal_events(sequence)
      ) STRICT;
    `);
    }
    if (version < 4) createGrantSchema(database);
    if (version < 5) createGrantSettingsSchema(database);
    if (version < 6) createCompactionSchema(database);
    if (version < 7) createChildSchema(database);
    if (version < 8) createSessionCatalogSchema(database);
    if (version < 9) {
      // A scalar key lets SQLite seek past equal-width sequences; expression tuples do not.
      database.exec(`CREATE INDEX ${HISTORY_INDEX}
      ON conversation_records_v1(runtime_id, history_id, session_id, profile_id,
        (printf('%03d', length(sequence)) || sequence))
      WHERE kind IN ('user-message', 'assistant-message')`);
      // Resolves a page anchor by submission and kind without scanning the session. Not partial:
      // SQLite cannot prove `kind = 'user-message'` implies a partial `kind IN (...)` clause.
      database.exec(`CREATE INDEX ${HISTORY_ANCHOR_INDEX}
      ON conversation_records_v1(runtime_id, history_id, session_id, profile_id, submission_id,
        kind, length(sequence), sequence)`);
      database.exec(`UPDATE journal_meta SET value = '${HISTORY_FORMAT}' WHERE key = 'format'`);
    }
    if (version < 10) {
      database.exec(`CREATE INDEX ${QUEUE_DISPATCH_INDEX}
      ON journal_queue_events_v3(admission_sequence, length(sequence), sequence)
      WHERE state = 'running'`);
      database.exec(`CREATE INDEX ${EFFECT_DISPATCH_INDEX}
      ON journal_effects(runtime_id, history_id, session_id, client_id, submission_id,
        length(intent_sequence), intent_sequence)`);
    }
    createSessionHomeSchema(database);
    database.exec(`UPDATE journal_meta SET value = '${SESSION_HOME_FORMAT}' WHERE key = 'format'`);
  });
}

export const CONVERSATION_TABLES = [
  "conversation_cuts_v1",
  "conversation_meta_v1",
  "conversation_records_v1",
  "conversation_submissions_v1",
] as const;

export const CONVERSATION_INDEXES = [
  "conversation_records_session_profile_sequence_v1",
  "conversation_submissions_session_order_v1",
] as const;

export function createConversationSchema(database: Database): void {
  database.exec(`
    CREATE TABLE conversation_meta_v1 (
      key TEXT PRIMARY KEY CHECK(key IN ('format', 'last_sequence')),
      value TEXT NOT NULL
    ) STRICT;
    CREATE TABLE conversation_submissions_v1 (
      runtime_id TEXT NOT NULL,
      history_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      admission_sequence TEXT NOT NULL,
      completed INTEGER NOT NULL CHECK(completed IN (0, 1)),
      PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id),
      UNIQUE(runtime_id, history_id, session_id, client_id, submission_id, profile_id),
      FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
        REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
    ) STRICT;
    CREATE INDEX conversation_submissions_session_order_v1
      ON conversation_submissions_v1(
        runtime_id, history_id, session_id, length(admission_sequence), admission_sequence
      );
    CREATE TABLE conversation_records_v1 (
      sequence TEXT PRIMARY KEY CHECK(
        length(sequence) BETWEEN 1 AND ${MAX_SEQUENCE_DIGITS} AND
        sequence NOT GLOB '*[^0-9]*' AND (sequence = '0' OR substr(sequence, 1, 1) <> '0')
      ),
      runtime_id TEXT NOT NULL,
      history_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('user-message', 'assistant-message', 'tool-result')),
      effect_id TEXT,
      content_json TEXT NOT NULL,
      provider_id TEXT,
      account_binding_id TEXT,
      opaque_json TEXT,
      UNIQUE(runtime_id, history_id, session_id, client_id, submission_id, profile_id, record_id),
      CHECK((provider_id IS NULL) = (account_binding_id IS NULL)),
      CHECK(opaque_json IS NULL OR provider_id IS NOT NULL),
      CHECK((kind = 'tool-result' AND effect_id IS NOT NULL) OR
            (kind <> 'tool-result' AND effect_id IS NULL)),
      CHECK((kind = 'assistant-message' AND provider_id IS NOT NULL) OR
            (kind <> 'assistant-message' AND provider_id IS NULL OR kind = 'tool-result')),
      CHECK(kind <> 'user-message' OR provider_id IS NULL),
      FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id)
        REFERENCES conversation_submissions_v1(
          runtime_id, history_id, session_id, client_id, submission_id, profile_id
        )
    ) STRICT;
    CREATE INDEX conversation_records_session_profile_sequence_v1
      ON conversation_records_v1(runtime_id, history_id, session_id, profile_id, length(sequence), sequence);
    CREATE TABLE conversation_cuts_v1 (
      runtime_id TEXT NOT NULL,
      history_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      submission_id TEXT NOT NULL,
      profile_id TEXT NOT NULL,
      request_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      account_binding_id TEXT NOT NULL,
      sequence TEXT NOT NULL CHECK(
        length(sequence) BETWEEN 1 AND ${MAX_SEQUENCE_DIGITS} AND
        sequence NOT GLOB '*[^0-9]*' AND (sequence = '0' OR substr(sequence, 1, 1) <> '0')
      ),
      record_sequences_json TEXT NOT NULL CHECK(length(record_sequences_json) <= ${MAX_CONVERSATION_RECORDS * 132}),
      PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id, request_id),
      FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id, profile_id)
        REFERENCES conversation_submissions_v1(
          runtime_id, history_id, session_id, client_id, submission_id, profile_id
        )
    ) STRICT;
    INSERT INTO conversation_meta_v1(key, value)
      VALUES ('format', '${CONVERSATION_FORMAT}'), ('last_sequence', '0');
  `);
}

export function isExactSchema(
  objects: readonly { readonly name: string }[],
  names: readonly string[],
): boolean {
  const actual = objects.map(({ name }) => name).toSorted();
  const expected = [...names].toSorted();
  return (
    actual.length === expected.length && actual.every((name, index) => name === expected[index])
  );
}

export function validateConversationSchema(database: Database): void {
  const rows = database.prepare("SELECT key, value FROM conversation_meta_v1").all() as {
    readonly key: string;
    readonly value: string;
  }[];
  const values = new Map(rows.map(({ key, value }) => [key, value]));
  const sequence = values.get("last_sequence");
  if (
    rows.length !== 2 ||
    values.get("format") !== CONVERSATION_FORMAT ||
    !sequence ||
    !validSequence(sequence)
  ) {
    throw new Error("unsupported or invalid SQLite conversation schema");
  }
  // Exact match, except where a session delete recorded that it removed the newest record.
  const newest = newestConversationSequence(database);
  if (
    newest !== BigInt(sequence) &&
    !(readPurgeMarker(database, PURGED_RECORDS_KEY) === sequence && newest < BigInt(sequence))
  ) {
    throw new Error("conversation sequence metadata does not match its records");
  }
}
