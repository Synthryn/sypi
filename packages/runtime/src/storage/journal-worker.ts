import { parentPort, workerData } from "node:worker_threads";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";

const SQLITE_VERSION = "3.51.3";
const SQLITE_SOURCE_ID =
  "2026-03-13 10:38:09 737ae4a34738ffa0c3ff7f9bb18df914dd1cad163f28fd6b6e114a344fe6d618";
const FORMAT = "journal-candidate-v1";
const MAX_SEQUENCE_DIGITS = 128;

export type EffectOutcome = "completed" | "failed" | "cancelled";
export type RecoveryState = "pending" | "outcome-unknown" | "completed" | "terminal";

export interface JournalScope {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
}

export interface JournalBuild {
  readonly nodeVersion: string;
  readonly sqliteVersion: string;
  readonly sqliteSourceId: string;
  readonly journalMode: "wal";
}

export interface JournalEffect {
  readonly effectId: string;
  readonly operationDigest: string;
  readonly intentSequence: string;
  readonly resultSequence: string | null;
  readonly outcome: EffectOutcome | null;
  readonly recovery: "outcome-unknown" | EffectOutcome;
}

export interface JournalSubmission {
  readonly scope: JournalScope;
  readonly payloadDigest: string;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
  readonly effects: readonly JournalEffect[];
}

export interface JournalTransition {
  readonly created: boolean;
  readonly sequence: string;
  readonly submission: JournalSubmission;
  readonly effect?: JournalEffect;
}

export type JournalCommand =
  | { readonly type: "admit"; readonly scope: JournalScope; readonly payloadDigest: string }
  | {
      readonly type: "intent";
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly operationDigest: string;
    }
  | {
      readonly type: "result";
      readonly scope: JournalScope;
      readonly effectId: string;
      readonly outcome: EffectOutcome;
    }
  | { readonly type: "read"; readonly scope: JournalScope }
  | { readonly type: "last-sequence" }
  | { readonly type: "close" };

export type JournalRequest = JournalCommand & { readonly id: number };

export type JournalMessage =
  | { readonly kind: "ready"; readonly build: JournalBuild }
  | { readonly kind: "fatal"; readonly error: { readonly name: string; readonly message: string } }
  | {
      readonly kind: "response";
      readonly id: number;
      readonly value?: unknown;
      readonly error?: { readonly name: string; readonly message: string };
    };

type Database = DatabaseSync;

interface RawSubmission {
  readonly payload_digest: string;
  readonly admission_sequence: string;
}

interface RawEffect {
  readonly effect_id: string;
  readonly operation_digest: string;
  readonly intent_sequence: string;
  readonly result_sequence: string | null;
  readonly outcome: EffectOutcome | null;
}

interface RawSequence {
  readonly value: string;
}

class JournalConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JournalConflictError";
  }
}

function conflict(message: string): never {
  throw new JournalConflictError(message);
}

function identityValues(scope: JournalScope): readonly string[] {
  return [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ];
}

function validSequence(value: string): boolean {
  return value.length <= MAX_SEQUENCE_DIGITS && /^(?:0|[1-9]\d*)$/u.test(value);
}

function sequenceValue(database: Database): string {
  const row = database
    .prepare("SELECT value FROM journal_meta WHERE key = 'last_sequence'")
    .get() as RawSequence | undefined;
  if (!row || !validSequence(row.value)) throw new Error("journal sequence metadata is invalid");
  return row.value;
}

function nextSequence(database: Database): string {
  const next = (BigInt(sequenceValue(database)) + 1n).toString();
  if (!validSequence(next)) throw new RangeError("journal event sequence exhausted");
  return next;
}

function writeEvent(
  database: Database,
  sequence: string,
  kind: "submission.admitted" | "effect.intent" | "effect.result",
  scope: JournalScope,
  effectId: string | null,
  payloadDigest: string | null,
  outcome: EffectOutcome | null,
): void {
  database
    .prepare(
      `INSERT INTO journal_events (
        sequence, kind, runtime_id, history_id, session_id, client_id,
        submission_id, effect_id, payload_digest, outcome
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(sequence, kind, ...identityValues(scope), effectId, payloadDigest, outcome);
  const updated = database
    .prepare("UPDATE journal_meta SET value = ? WHERE key = 'last_sequence'")
    .run(sequence);
  if (updated.changes !== 1 && updated.changes !== 1n) {
    throw new Error("journal sequence metadata is missing");
  }
}

function transaction<T>(database: Database, run: () => T): T {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      database.exec("ROLLBACK");
    } catch {
      // Preserve the transaction failure.
    }
    throw error;
  }
}

function readEffects(database: Database, scope: JournalScope): JournalEffect[] {
  const rows = database
    .prepare(
      `SELECT effect_id, operation_digest, intent_sequence, result_sequence, outcome
       FROM journal_effects
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?
       ORDER BY effect_id`,
    )
    .all(...identityValues(scope)) as unknown as RawEffect[];
  return rows.map((row) => ({
    effectId: row.effect_id,
    operationDigest: row.operation_digest,
    intentSequence: row.intent_sequence,
    resultSequence: row.result_sequence,
    outcome: row.outcome,
    recovery: row.outcome ?? "outcome-unknown",
  }));
}

function findSubmission(database: Database, scope: JournalScope): RawSubmission | undefined {
  return database
    .prepare(
      `SELECT payload_digest, admission_sequence FROM journal_submissions
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`,
    )
    .get(...identityValues(scope)) as RawSubmission | undefined;
}

function readSubmission(database: Database, scope: JournalScope): JournalSubmission | undefined {
  const row = findSubmission(database, scope);
  if (!row) return undefined;
  const effects = readEffects(database, scope);
  const recovery =
    effects.length === 0
      ? "pending"
      : effects.some((effect) => effect.outcome === null)
        ? "outcome-unknown"
        : effects.every((effect) => effect.outcome === "completed")
          ? "completed"
          : "terminal";
  return {
    scope,
    payloadDigest: row.payload_digest,
    admissionSequence: row.admission_sequence,
    recovery,
    effects,
  };
}

function submit(database: Database, scope: JournalScope, payloadDigest: string): JournalTransition {
  return transaction(database, () => {
    const existing = findSubmission(database, scope);
    if (existing) {
      if (existing.payload_digest !== payloadDigest) {
        conflict("submission identity was already admitted with different content");
      }
      const submission = readSubmission(database, scope);
      if (!submission) throw new Error("journal submission disappeared");
      return { created: false, sequence: existing.admission_sequence, submission };
    }

    const sequence = nextSequence(database);
    database
      .prepare(
        `INSERT INTO journal_submissions (
          runtime_id, history_id, session_id, client_id, submission_id,
          payload_digest, admission_sequence
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...identityValues(scope), payloadDigest, sequence);
    writeEvent(database, sequence, "submission.admitted", scope, null, payloadDigest, null);
    const submission = readSubmission(database, scope);
    if (!submission) throw new Error("journal submission insert failed");
    return { created: true, sequence, submission };
  });
}

function recordIntent(
  database: Database,
  scope: JournalScope,
  effectId: string,
  operationDigest: string,
): JournalTransition {
  return transaction(database, () => {
    if (!findSubmission(database, scope)) throw new Error("journal submission is not admitted");
    const existing = database
      .prepare(
        `SELECT effect_id, operation_digest, intent_sequence, result_sequence, outcome
         FROM journal_effects
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND effect_id = ?`,
      )
      .get(...identityValues(scope), effectId) as RawEffect | undefined;
    if (existing) {
      if (existing.operation_digest !== operationDigest) {
        conflict("effect identity was already recorded with different content");
      }
      const submission = readSubmission(database, scope);
      if (!submission) throw new Error("journal submission disappeared");
      const effect = submission.effects.find((item) => item.effectId === effectId);
      if (!effect) throw new Error("journal effect disappeared");
      return { created: false, sequence: effect.intentSequence, submission, effect };
    }

    const sequence = nextSequence(database);
    database
      .prepare(
        `INSERT INTO journal_effects (
          runtime_id, history_id, session_id, client_id, submission_id,
          effect_id, operation_digest, intent_sequence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...identityValues(scope), effectId, operationDigest, sequence);
    writeEvent(database, sequence, "effect.intent", scope, effectId, operationDigest, null);
    const submission = readSubmission(database, scope);
    const effect = submission?.effects.find((item) => item.effectId === effectId);
    if (!submission || !effect) throw new Error("journal effect insert failed");
    return { created: true, sequence, submission, effect };
  });
}

function recordResult(
  database: Database,
  scope: JournalScope,
  effectId: string,
  outcome: EffectOutcome,
): JournalTransition {
  return transaction(database, () => {
    const existing = database
      .prepare(
        `SELECT effect_id, operation_digest, intent_sequence, result_sequence, outcome
         FROM journal_effects
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND effect_id = ?`,
      )
      .get(...identityValues(scope), effectId) as RawEffect | undefined;
    if (!existing) throw new Error("effect intent is not recorded");
    if (existing.result_sequence !== null) {
      if (existing.outcome !== outcome)
        conflict("effect result identity conflicts with its receipt");
      const submission = readSubmission(database, scope);
      const effect = submission?.effects.find((item) => item.effectId === effectId);
      if (!submission || !effect) throw new Error("journal effect disappeared");
      return { created: false, sequence: existing.result_sequence, submission, effect };
    }

    const sequence = nextSequence(database);
    database
      .prepare(
        `UPDATE journal_effects SET result_sequence = ?, outcome = ?
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND effect_id = ? AND result_sequence IS NULL`,
      )
      .run(sequence, outcome, ...identityValues(scope), effectId);
    writeEvent(database, sequence, "effect.result", scope, effectId, null, outcome);
    const submission = readSubmission(database, scope);
    const effect = submission?.effects.find((item) => item.effectId === effectId);
    if (!submission || !effect) throw new Error("journal effect result insert failed");
    return { created: true, sequence, submission, effect };
  });
}

async function openDatabase(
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

    const objects = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { readonly name: string }[];
    const expectedTables = [
      "journal_effects",
      "journal_events",
      "journal_meta",
      "journal_submissions",
    ];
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
    } else {
      if (
        objects.length !== expectedTables.length ||
        objects.some((object, index) => object.name !== expectedTables[index])
      ) {
        throw new Error(
          "unsupported SQLite journal schema; refusing implicit migration or downgrade",
        );
      }
      const meta = database.prepare("SELECT key, value FROM journal_meta").all() as {
        readonly key: string;
        readonly value: string;
      }[];
      const values = new Map(meta.map(({ key, value }) => [key, value]));
      const lastSequence = values.get("last_sequence");
      if (values.get("format") !== FORMAT || !lastSequence || !validSequence(lastSequence)) {
        throw new Error(
          "unsupported or invalid SQLite journal format; refusing implicit migration or downgrade",
        );
      }
      const lastEvent = database
        .prepare(
          "SELECT sequence FROM journal_events ORDER BY length(sequence) DESC, sequence DESC LIMIT 1",
        )
        .get() as { readonly sequence: string } | undefined;
      if ((lastEvent?.sequence ?? "0") !== lastSequence) {
        throw new Error("journal sequence metadata does not match its events");
      }
      const mode = database.prepare("PRAGMA journal_mode = WAL").get() as
        | { readonly journal_mode: string }
        | undefined;
      if (mode?.journal_mode !== "wal") throw new Error("SQLite WAL mode is unavailable");
    }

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

function errorValue(error: unknown): { readonly name: string; readonly message: string } {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

async function startWorker(databasePath: string): Promise<void> {
  const port = parentPort;
  if (!port) return;
  const send = port.postMessage.bind(port);
  let opened: { readonly database: Database; readonly build: JournalBuild } | undefined;
  try {
    opened = await openDatabase(databasePath);
    const database = opened.database;
    send({ kind: "ready", build: opened.build } satisfies JournalMessage);
    port.on("message", (message: JournalRequest) => {
      try {
        let value: unknown;
        switch (message.type) {
          case "admit":
            value = submit(database, message.scope, message.payloadDigest);
            break;
          case "intent":
            value = recordIntent(
              database,
              message.scope,
              message.effectId,
              message.operationDigest,
            );
            break;
          case "result":
            value = recordResult(database, message.scope, message.effectId, message.outcome);
            break;
          case "read":
            value = readSubmission(database, message.scope);
            break;
          case "last-sequence":
            value = sequenceValue(database);
            break;
          case "close":
            database.close();
            send({
              kind: "response",
              id: message.id,
              value: undefined,
            } satisfies JournalMessage);
            port.close();
            return;
        }
        send({
          kind: "response",
          id: message.id,
          value,
        } satisfies JournalMessage);
      } catch (error) {
        send({
          kind: "response",
          id: message.id,
          error: errorValue(error),
        } satisfies JournalMessage);
      }
    });
  } catch (error) {
    try {
      opened?.database.close();
    } catch {
      // Preserve the startup failure.
    }
    send({ kind: "fatal", error: errorValue(error) } satisfies JournalMessage);
    port.close();
  }
}

const bootstrap = workerData as
  | { readonly kind?: string; readonly databasePath?: string }
  | undefined;
if (bootstrap?.kind === "sypi-journal-candidate" && typeof bootstrap.databasePath === "string") {
  void startWorker(bootstrap.databasePath);
}
