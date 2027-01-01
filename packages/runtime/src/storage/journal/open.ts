import { chmodSync, closeSync, openSync } from "node:fs";
import { basename, dirname } from "node:path";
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
  MINIMUM_SQLITE_VERSION,
  assertJournalSchemaVersion,
  createConversationSchema,
  isExactSchema,
  supportsSqlite,
  upgradeJournalSchema,
  validateConversationSchema,
} from "./schema.ts";
import { NEWEST_EVENT_SQL, PURGED_EVENTS_KEY } from "./purge-markers.ts";
import { type Database, type JournalBuild } from "./types.ts";
import { readSnapshot, transaction } from "./events.ts";
import { backUpBeforeRepair, expireRepairBackup } from "./repair-backup.ts";
import { closeInterruptedTurns, hasInterruptedTurns, suspendQueuedAdmissions } from "./queue.ts";
import { CLOSE_CUT_OFF_COMMANDS } from "../shell-history.ts";
import { validSequenceCut } from "./validators.ts";
import { finishRecovery, recoverJournal } from "./recovery.ts";
import { isDamaged } from "./salvage.ts";
import { pinRuntimeId } from "../runtime-id.ts";

/**
 * A runtime opens the journal only while it holds the state directory, so two runtimes never open one
 * store. openJournal itself takes no lock: callers that race to create one file see "already exists"
 * or a lock timeout, and reopening sees the winner's finished schema.
 */
export async function openDatabase(
  databasePath: string,
): Promise<{ database: Database; build: JournalBuild }> {
  finishRecovery(databasePath);
  for (let attempt = 1; ; attempt++) {
    try {
      return await openPinned(databasePath);
    } catch (error) {
      if (isDamaged(error)) {
        await recoverJournal(databasePath, openDatabaseOnce);
        return openPinned(databasePath);
      }
      const raced = error instanceof Error && /already exists|locked|busy/iu.test(error.message);
      if (!raced || attempt >= 6) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt));
    }
  }
}

/** The repair `openDatabase` makes by itself, for damage that does not stop the file from opening. */
export async function repairDamagedJournal(databasePath: string): Promise<void> {
  await recoverJournal(databasePath, openDatabaseOnce);
}

async function openPinned(databasePath: string): ReturnType<typeof openDatabaseOnce> {
  const opened = await openDatabaseOnce(databasePath);
  try {
    if (basename(databasePath) === "journal.sqlite")
      pinRuntimeId(opened.database, dirname(databasePath));
  } catch (error) {
    opened.database.close();
    throw error;
  }
  return opened;
}

const unless = (code: string, action: () => void): void => {
  try {
    action();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== code) throw error;
  }
};

/** Conversations are private. SQLite gives a new -wal and -shm the database file's mode. */
function keepPrivate(databasePath: string): void {
  // Only ever creates: closing a descriptor of an open database would drop this process's locks.
  unless("EEXIST", () => closeSync(openSync(databasePath, "wx", 0o600)));
  for (const suffix of ["", "-wal", "-shm"])
    unless("ENOENT", () => chmodSync(`${databasePath}${suffix}`, 0o600));
}

async function openDatabaseOnce(
  databasePath: string,
): Promise<{ database: Database; build: JournalBuild }> {
  const { DatabaseSync } = await import("node:sqlite");
  keepPrivate(databasePath);
  const database = new DatabaseSync(databasePath, {
    timeout: 1000,
    enableForeignKeyConstraints: true,
  });
  try {
    // Deleted text is overwritten, so an erased session cannot be read back from free pages.
    database.exec("PRAGMA secure_delete = ON");
    const actual = database
      .prepare("SELECT sqlite_version() AS version, sqlite_source_id() AS source_id")
      .get() as { readonly version: string; readonly source_id: string } | undefined;
    if (actual === undefined || !supportsSqlite(actual.version)) {
      throw new Error(
        `unsupported SQLite build: ${MINIMUM_SQLITE_VERSION} or newer is required (WAL-reset fix); got ${actual?.version ?? "unknown"}`,
      );
    }

    let schemaVersion = 1;
    const readMeta = () =>
      database.prepare("SELECT key, value FROM journal_meta").all() as {
        readonly key: string;
        readonly value: string;
      }[];
    // One read snapshot: another runtime may finish creating or upgrading the schema between the two
    // reads, and objects from before with a format from after look like a corrupt store.
    const { objects, meta } = readSnapshot(database, () => {
      const names = database
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { readonly name: string }[];
      return {
        objects: names,
        meta: names.some(({ name }) => name === "journal_meta") ? readMeta() : [],
      };
    });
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
    const indexedSchemaObjects = [...currentConversationSchemaObjects, LATEST_ADMISSION_INDEX];
    const indexedSchema = isExactSchema(objects, indexedSchemaObjects);
    const queueSchemaObjects = [
      ...indexedSchemaObjects,
      "journal_queue_v3",
      "journal_queue_events_v3",
      "journal_approvals_v3",
    ];
    const queueSchema = isExactSchema(objects, queueSchemaObjects);
    const authoritySchemaObjects = [...queueSchemaObjects, ...GRANT_TABLES];
    const authoritySchema = isExactSchema(objects, authoritySchemaObjects);
    const settingsSchemaObjects = [...authoritySchemaObjects, GRANT_SETTINGS_TABLE];
    const settingsSchema = isExactSchema(objects, settingsSchemaObjects);
    const compactionSchemaObjects = [...settingsSchemaObjects, ...COMPACTION_SCHEMA_OBJECTS];
    const compactionSchema = isExactSchema(objects, compactionSchemaObjects);
    const childSchemaObjects = [...compactionSchemaObjects, ...CHILD_SCHEMA_OBJECTS];
    const childSchema = isExactSchema(objects, childSchemaObjects);
    const catalogSchemaObjects = [...childSchemaObjects, ...SESSION_CATALOG_SCHEMA_OBJECTS];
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
        throw new Error("unrecognized SQLite journal schema; refusing to open it");
      }
      schemaVersion = assertJournalSchemaVersion(meta.find(({ key }) => key === "format")?.value);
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
      const { values, lastEvent } = readSnapshot(database, () => ({
        values: new Map(readMeta().map(({ key, value }) => [key, value])),
        lastEvent: database
          .prepare(
            schemaVersion >= 3
              ? NEWEST_EVENT_SQL
              : "SELECT sequence FROM journal_events ORDER BY length(sequence) DESC, sequence DESC LIMIT 1",
          )
          .get() as { readonly sequence: string } | undefined,
      }));
      const lastSequence = values.get("last_sequence");
      if (!lastSequence || !validSequenceCut(lastSequence)) {
        throw new Error("invalid SQLite journal sequence metadata; refusing to open it");
      }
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
        readSnapshot(database, () => validateConversationSchema(database));
      }
    }
    if (schemaVersion < JOURNAL_SCHEMA_VERSION) upgradeJournalSchema(database);
    sessionCatalogRevision(database);
    expireRepairBackup(databasePath);
    const repair = hasInterruptedTurns(database) && backUpBeforeRepair(database, databasePath);
    suspendQueuedAdmissions(database);
    if (repair) closeInterruptedTurns(database);
    database.exec(CLOSE_CUT_OFF_COMMANDS);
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
