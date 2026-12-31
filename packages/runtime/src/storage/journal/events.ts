import {
  type Database,
  type EffectOutcome,
  type JournalConflictName,
  type JournalScope,
  type RawSequence,
  type RawSubmission,
} from "./types.ts";
import { validSequenceCut } from "./validators.ts";

export const MAX_SEQUENCE_DIGITS = 128;

class JournalConflictError extends Error {
  constructor(message: string, name: JournalConflictName) {
    super(message);
    this.name = name;
  }
}

export function conflict(
  message: string,
  name: JournalConflictName = "JournalConflictError",
): never {
  throw new JournalConflictError(message, name);
}

export function sameScope(left: JournalScope, right: JournalScope): boolean {
  return (
    left.identity.runtimeId === right.identity.runtimeId &&
    left.identity.historyId === right.identity.historyId &&
    left.identity.sessionId === right.identity.sessionId &&
    left.clientId === right.clientId &&
    left.submissionId === right.submissionId
  );
}

export function identityValues(scope: JournalScope): readonly string[] {
  return [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.clientId,
    scope.submissionId,
  ];
}

export const SUBMISSION_RECOVERY_SQL = `CASE
  WHEN NOT EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
  ) THEN 'pending'
  WHEN EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
      AND effect.outcome IS NULL
  ) THEN 'outcome-unknown'
  WHEN NOT EXISTS (
    SELECT 1 FROM journal_effects AS effect
    WHERE effect.runtime_id = submission.runtime_id
      AND effect.history_id = submission.history_id
      AND effect.session_id = submission.session_id
      AND effect.client_id = submission.client_id
      AND effect.submission_id = submission.submission_id
      AND effect.outcome <> 'completed'
  ) THEN 'completed'
  ELSE 'terminal'
END`;

export function sequenceValue(database: Database): string {
  const row = database
    .prepare("SELECT value FROM journal_meta WHERE key = 'last_sequence'")
    .get() as RawSequence | undefined;
  if (!row || !validSequenceCut(row.value)) throw new Error("journal sequence metadata is invalid");
  return row.value;
}

export function nextSequence(database: Database): string {
  const next = (BigInt(sequenceValue(database)) + 1n).toString();
  if (!validSequenceCut(next)) throw new RangeError("journal event sequence exhausted");
  return next;
}

export function writeEvent(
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

/**
 * Runs reads that must agree with each other. Without it another connection can write between two of
 * them, and a healthy store looks as if its counter and its rows had come apart.
 */
export function readSnapshot<T>(database: Database, read: () => T): T {
  database.exec("BEGIN");
  try {
    return read();
  } finally {
    database.exec("COMMIT");
  }
}

export function transaction<T>(database: Database, run: () => T): T {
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

export function findSubmission(database: Database, scope: JournalScope): RawSubmission | undefined {
  return database
    .prepare(
      `SELECT payload_digest, admission_sequence FROM journal_submissions
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`,
    )
    .get(...identityValues(scope)) as RawSubmission | undefined;
}
