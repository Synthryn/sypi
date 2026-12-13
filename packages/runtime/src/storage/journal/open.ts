import { SESSION_HOME_SCHEMA_OBJECTS } from "../session-home.ts";
import { SESSION_CATALOG_SCHEMA_OBJECTS, sessionCatalogRevision } from "../session-catalog.ts";
import { recoverChildren, CHILD_SCHEMA_OBJECTS } from "../child-work.ts";
import { COMPACTION_SCHEMA_OBJECTS } from "../compaction-schema.ts";
import { GRANT_TABLES, GRANT_SETTINGS_TABLE } from "../../permissions/grants.ts";
import {
  CONVERSATION_INDEXES,
  CONVERSATION_TABLES,
  EFFECT_DISPATCH_INDEX,
  FORMAT,
  HISTORY_ANCHOR_INDEX,
  HISTORY_INDEX,
  JOURNAL_SCHEMA_VERSION,
  LATEST_ADMISSION_INDEX,
  QUEUE_DISPATCH_INDEX,
  SQLITE_SOURCE_ID,
  SQLITE_VERSION,
  assertJournalSchemaVersion,
  createConversationSchema,
  isExactSchema,
  upgradeJournalSchema,
  validateConversationSchema,
} from "./schema.ts";
import { PURGED_EVENTS_KEY } from "./purge-markers.ts";
import { type Database, type JournalBuild } from "./types.ts";
import { transaction, validSequence } from "./events.ts";
import { suspendQueuedAdmissions } from "./queue.ts";

/**
 * Two runtimes opening one fresh home both see an empty schema and race to create it; the loser fails
 * with "already exists" or a lock timeout. Reopening sees the winner's finished schema, so retry those.
 */
export async function openDatabase(
  databasePath: string,
): Promise<{ database: Database; build: JournalBuild }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openDatabaseOnce(databasePath);
    } catch (error) {
      const raced = error instanceof Error && /already exists|locked|busy/iu.test(error.message);
      if (!raced || attempt >= 6) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

async function openDatabaseOnce(
  databasePath: string,
): Promise<{ database: Database; build: JournalBuild }> {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(databasePath, {
    timeout: 1000,
    enableForeignKeyConstraints: true,
  });
  try {
    const actual = database
      .prepare("SELECT sqlite_version() AS version, sqlite_source_id() AS source_id")
      .get() as { readonly version: string; readonly source_id: string } | undefined;
    if (actual?.version !== SQLITE_VERSION || actual.source_id !== SQLITE_SOURCE_ID) {
      throw new Error(
        `unsupported SQLite build: expected ${SQLITE_VERSION} / ${SQLITE_SOURCE_ID}; got ${actual?.version ?? "unknown"} / ${actual?.source_id ?? "unknown"}`,
      );
    }

    let schemaVersion = 1;
    // One read snapshot: another runtime may finish creating or upgrading the schema between the two
    // reads, and objects from before with a format from after look like a corrupt store.
    database.exec("BEGIN");
    let objects: { readonly name: string }[];
    let meta: { readonly key: string; readonly value: string }[];
    try {
      objects = database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { readonly name: string }[];
      meta = objects.some(({ name }) => name === "journal_meta")
        ? (database.prepare("SELECT key, value FROM journal_meta").all() as typeof meta)
        : [];
    } finally {
      database.exec("COMMIT");
    }
    const baseSchemaObjects = [
      "journal_effects",
      "journal_events",
      "journal_meta",
      "journal_submissions",
    ];
    const currentConversationSchemaObjects = [
      ...baseSchemaObjects,
      ...CONVERSATION_TABLES,
      ...CONVERSATION_INDEXES,
    ];
    const baseSchema = isExactSchema(objects, baseSchemaObjects);
    const currentConversationSchema = isExactSchema(objects, currentConversationSchemaObjects);
    const indexedSchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
    ]);
    const queueSchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
    ]);
    const authoritySchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
      ...GRANT_TABLES,
    ]);
    const settingsSchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
      ...GRANT_TABLES,
      GRANT_SETTINGS_TABLE,
    ]);
    const compactionSchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
      ...GRANT_TABLES,
      GRANT_SETTINGS_TABLE,
      ...COMPACTION_SCHEMA_OBJECTS,
    ]);
    const childSchema = isExactSchema(objects, [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
      ...GRANT_TABLES,
      GRANT_SETTINGS_TABLE,
      ...COMPACTION_SCHEMA_OBJECTS,
      ...CHILD_SCHEMA_OBJECTS,
    ]);
    const catalogSchemaObjects = [
      ...currentConversationSchemaObjects,
      LATEST_ADMISSION_INDEX,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
      ...GRANT_TABLES,
      GRANT_SETTINGS_TABLE,
      ...COMPACTION_SCHEMA_OBJECTS,
      ...CHILD_SCHEMA_OBJECTS,
      ...SESSION_CATALOG_SCHEMA_OBJECTS,
    ];
    const catalogSchema = isExactSchema(objects, catalogSchemaObjects);
    const historySchemaObjects = [...catalogSchemaObjects, HISTORY_INDEX, HISTORY_ANCHOR_INDEX];
    const historySchema = isExactSchema(objects, historySchemaObjects);
    const dispatchSchemaObjects = [
      ...historySchemaObjects,
      QUEUE_DISPATCH_INDEX,
      EFFECT_DISPATCH_INDEX,
    ];
    const dispatchSchema = isExactSchema(objects, dispatchSchemaObjects);
    const homeSchema = isExactSchema(objects, [
      ...dispatchSchemaObjects,
      ...SESSION_HOME_SCHEMA_OBJECTS,
    ]);
    if (objects.length === 0) {
      const mode = database.prepare("PRAGMA journal_mode = WAL").get() as
        | { readonly journal_mode: string }
        | undefined;
      if (mode?.journal_mode !== "wal") throw new Error("SQLite WAL mode is unavailable");
      transaction(database, () => {
        database.exec(`
          CREATE TABLE journal_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
          ) STRICT;
          CREATE TABLE journal_submissions (
            runtime_id TEXT NOT NULL,
            history_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            submission_id TEXT NOT NULL,
            payload_digest TEXT NOT NULL CHECK(length(payload_digest) = 64),
            admission_sequence TEXT NOT NULL,
            PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id)
          ) STRICT;
          CREATE TABLE journal_effects (
            runtime_id TEXT NOT NULL,
            history_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            submission_id TEXT NOT NULL,
            effect_id TEXT NOT NULL,
            operation_digest TEXT NOT NULL CHECK(length(operation_digest) = 64),
            intent_sequence TEXT NOT NULL,
            result_sequence TEXT,
            outcome TEXT CHECK(outcome IS NULL OR outcome IN ('completed', 'failed', 'cancelled')),
            PRIMARY KEY(runtime_id, history_id, session_id, client_id, submission_id, effect_id),
            FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
              REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
          ) STRICT;
          CREATE TABLE journal_events (
            sequence TEXT PRIMARY KEY,
            kind TEXT NOT NULL CHECK(kind IN ('submission.admitted', 'effect.intent', 'effect.result')),
            runtime_id TEXT NOT NULL,
            history_id TEXT NOT NULL,
            session_id TEXT NOT NULL,
            client_id TEXT NOT NULL,
            submission_id TEXT NOT NULL,
            effect_id TEXT,
            payload_digest TEXT CHECK(payload_digest IS NULL OR length(payload_digest) = 64),
            outcome TEXT CHECK(outcome IS NULL OR outcome IN ('completed', 'failed', 'cancelled')),
            FOREIGN KEY(runtime_id, history_id, session_id, client_id, submission_id)
              REFERENCES journal_submissions(runtime_id, history_id, session_id, client_id, submission_id)
          ) STRICT;
          INSERT INTO journal_meta(key, value) VALUES ('format', '${FORMAT}'), ('last_sequence', '0');
        `);
      });
      transaction(database, () => createConversationSchema(database));
    } else {
      if (
        !baseSchema &&
        !currentConversationSchema &&
        !indexedSchema &&
        !queueSchema &&
        !authoritySchema &&
        !settingsSchema &&
        !compactionSchema &&
        !childSchema &&
        !catalogSchema &&
        !historySchema &&
        !dispatchSchema &&
        !homeSchema
      ) {
        throw new Error(
          "unsupported SQLite journal schema; refusing implicit migration or downgrade",
        );
      }
      const values = new Map(meta.map(({ key, value }) => [key, value]));
      schemaVersion = assertJournalSchemaVersion(values.get("format"));
      if (
        (schemaVersion === 2) !== indexedSchema ||
        (schemaVersion === 3) !== queueSchema ||
        (schemaVersion === 4) !== authoritySchema ||
        (schemaVersion === 5) !== settingsSchema ||
        (schemaVersion === 6) !== compactionSchema ||
        (schemaVersion === 7) !== childSchema ||
        (schemaVersion === 8) !== catalogSchema ||
        (schemaVersion === 9) !== historySchema ||
        (schemaVersion === 10) !== dispatchSchema ||
        (schemaVersion === 11) !== homeSchema
      )
        throw new Error(`invalid SQLite journal schema for version ${schemaVersion}`);
      const lastSequence = values.get("last_sequence");
      if (!lastSequence || !validSequence(lastSequence)) {
        throw new Error(
          "unsupported or invalid SQLite journal format; refusing implicit migration or downgrade",
        );
      }
      const lastEvent = database
        .prepare(
          schemaVersion >= 3
            ? "SELECT sequence FROM (SELECT sequence FROM journal_events UNION ALL SELECT sequence FROM journal_queue_events_v3 UNION ALL SELECT sequence FROM journal_approvals_v3) ORDER BY length(sequence) DESC, sequence DESC LIMIT 1"
            : "SELECT sequence FROM journal_events ORDER BY length(sequence) DESC, sequence DESC LIMIT 1",
        )
        .get() as { readonly sequence: string } | undefined;
      // Exact match, except where a session delete recorded that it removed the newest event.
      const newest = lastEvent?.sequence ?? "0";
      if (
        newest !== lastSequence &&
        !(values.get(PURGED_EVENTS_KEY) === lastSequence && BigInt(newest) < BigInt(lastSequence))
      ) {
        throw new Error("journal sequence metadata does not match its events");
      }
      const mode = database.prepare("PRAGMA journal_mode = WAL").get() as
        | { readonly journal_mode: string }
        | undefined;
      if (mode?.journal_mode !== "wal") throw new Error("SQLite WAL mode is unavailable");
      if (baseSchema) {
        transaction(database, () => createConversationSchema(database));
      } else {
        validateConversationSchema(database);
      }
    }
    if (schemaVersion < JOURNAL_SCHEMA_VERSION) upgradeJournalSchema(database);
    sessionCatalogRevision(database);
    suspendQueuedAdmissions(database);
    transaction(database, () => recoverChildren(database));

    return {
      database,
      build: {
        nodeVersion: process.version,
        sqliteVersion: actual.version,
        sqliteSourceId: actual.source_id,
        journalMode: "wal",
      },
    };
  } catch (error) {
    try {
      database.close();
    } catch {
      // Preserve the startup failure.
    }
    throw error;
  }
}
