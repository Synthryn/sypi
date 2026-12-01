import { insertChildAdmission } from "../child-work.ts";
import { isDeepStrictEqual } from "node:util";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import { type ConversationScope } from "../conversation.ts";
import {
  type AdmissionMetadata,
  type Database,
  type EffectOutcome,
  type JournalEffect,
  type JournalEnqueue,
  type JournalScope,
  type JournalSubmission,
  type JournalTransition,
  type RawEffect,
  type RawSubmission,
  type RecordedSessionSummary,
} from "./types.ts";
import {
  conflict,
  identityValues,
  nextSequence,
  transaction,
  validSequence,
  writeEvent,
} from "./events.ts";
import { readQueue } from "./queue.ts";
import { assertConversationScope } from "./conversation-records.ts";

function latestAdmissionQuery(allClients: boolean): string {
  return `
  SELECT admission.submission_id, admission.admission_sequence,
    conversation.admission_sequence AS conversation_sequence, conversation.completed
  FROM journal_submissions AS admission
  LEFT JOIN conversation_submissions_v1 AS conversation
    ON conversation.runtime_id = admission.runtime_id
    AND conversation.history_id = admission.history_id
    AND conversation.client_id = admission.client_id
    AND conversation.session_id = admission.session_id
    AND conversation.submission_id = admission.submission_id
  WHERE admission.runtime_id = ? AND admission.history_id = ?
    AND ${allClients ? "? IS NULL" : "admission.client_id = ?"} AND admission.session_id = ?
  ORDER BY length(admission.admission_sequence) DESC, admission.admission_sequence DESC LIMIT 1`;
}

export const LATEST_ADMISSION_QUERY = latestAdmissionQuery(false);

const USER_LATEST_ADMISSION_QUERY = latestAdmissionQuery(true);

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

export function findSubmission(database: Database, scope: JournalScope): RawSubmission | undefined {
  return database
    .prepare(
      `SELECT payload_digest, admission_sequence FROM journal_submissions
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`,
    )
    .get(...identityValues(scope)) as RawSubmission | undefined;
}

export function readLatestAdmission(
  database: Database,
  identity: EventHistoryIdentity,
  clientId: string | null,
): RecordedSessionSummary | undefined {
  const row = database
    .prepare(clientId === null ? USER_LATEST_ADMISSION_QUERY : LATEST_ADMISSION_QUERY)
    .get(identity.runtimeId, identity.historyId, clientId, identity.sessionId) as
    | {
        submission_id: string;
        admission_sequence: string;
        conversation_sequence: string | null;
        completed: number | null;
      }
    | undefined;
  if (!row) return undefined;
  return {
    identity,
    submissionId: row.submission_id,
    admissionSequence: row.admission_sequence,
    completion:
      row.conversation_sequence !== row.admission_sequence
        ? "unavailable"
        : row.completed === 1
          ? "completed"
          : row.completed === 0
            ? "incomplete"
            : "unavailable",
  };
}

export function readAdmissionMetadata(
  database: Database,
  scope: ConversationScope,
): AdmissionMetadata | undefined {
  assertConversationScope(scope);
  const hasConversation =
    database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_submissions_v1'",
      )
      .get() !== undefined;
  const row = database
    .prepare(
      hasConversation
        ? `SELECT admission.admission_sequence, conversation.profile_id,
         conversation.admission_sequence AS conversation_sequence, conversation.completed
       FROM journal_submissions AS admission
       LEFT JOIN conversation_submissions_v1 AS conversation
         ON conversation.runtime_id = admission.runtime_id
         AND conversation.history_id = admission.history_id
         AND conversation.session_id = admission.session_id
         AND conversation.client_id = admission.client_id
         AND conversation.submission_id = admission.submission_id
       WHERE admission.runtime_id = ? AND admission.history_id = ? AND admission.session_id = ?
         AND admission.client_id = ? AND admission.submission_id = ?`
        : `SELECT admission_sequence FROM journal_submissions
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`,
    )
    .get(...identityValues(scope)) as
    | {
        admission_sequence: string;
        profile_id?: string | null;
        conversation_sequence?: string | null;
        completed?: number | null;
      }
    | undefined;
  if (!row) return undefined;
  if (
    typeof row.admission_sequence !== "string" ||
    !validSequence(row.admission_sequence) ||
    row.admission_sequence === "0"
  )
    throw new Error("journal admission sequence is invalid");
  if (row.profile_id === undefined || row.profile_id === null) {
    if (
      (row.conversation_sequence !== null && row.conversation_sequence !== undefined) ||
      (row.completed !== null && row.completed !== undefined)
    )
      throw new Error("conversation admission metadata is invalid");
    return { admissionSequence: row.admission_sequence, completion: "unavailable" };
  }
  if (row.profile_id !== scope.profileId) conflict("conversation admission profile does not match");
  if (
    row.conversation_sequence !== row.admission_sequence ||
    (row.completed !== 0 && row.completed !== 1)
  )
    throw new Error("conversation admission metadata does not match its journal admission");
  return {
    admissionSequence: row.admission_sequence,
    completion: row.completed === 1 ? "completed" : "incomplete",
    profileId: row.profile_id,
  };
}

export function readSubmission(
  database: Database,
  scope: JournalScope,
): JournalSubmission | undefined {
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
  const queue = readQueue(database, scope);
  return {
    scope,
    payloadDigest: row.payload_digest,
    admissionSequence: row.admission_sequence,
    recovery,
    effects,
    ...(queue ? { queue } : {}),
  };
}

export function submit(
  database: Database,
  scope: JournalScope,
  payloadDigest: string,
  enqueue?: JournalEnqueue,
): JournalTransition {
  return transaction(database, () => {
    const existing = findSubmission(database, scope);
    if (existing) {
      if (existing.payload_digest !== payloadDigest) {
        conflict("submission identity was already admitted with different content");
      }
      const submission = readSubmission(database, scope);
      if (!submission) throw new Error("journal submission disappeared");
      if (
        enqueue &&
        (!submission.queue ||
          submission.queue.enqueue.profileId !== enqueue.profileId ||
          submission.queue.enqueue.selectionRevision !== enqueue.selectionRevision ||
          !isDeepStrictEqual(submission.queue.enqueue.message, enqueue.message))
      )
        conflict("submission identity was already enqueued with a different selection");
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
    if (enqueue?.child) insertChildAdmission(database, enqueue.child);
    if (enqueue) {
      database
        .prepare("INSERT INTO journal_queue_v3 VALUES (?, ?, 'queued', ?, NULL)")
        .run(sequence, JSON.stringify(enqueue), sequence);
      database
        .prepare("INSERT INTO journal_queue_events_v3 VALUES (?, ?, 'queued')")
        .run(sequence, sequence);
    }
    const submission = readSubmission(database, scope);
    if (!submission) throw new Error("journal submission insert failed");
    return { created: true, sequence, submission };
  });
}

export function recordIntent(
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
    const queue = readQueue(database, scope);
    if (queue && queue.state !== "running") conflict("queued submission is not running");

    const existingConversationResult = database
      .prepare(
        `SELECT 1 AS present FROM conversation_records_v1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND effect_id = ? LIMIT 1`,
      )
      .get(...identityValues(scope), effectId);
    if (existingConversationResult) {
      conflict("tool call identity already has a conversation result");
    }

    const completedConversation = database
      .prepare(
        `SELECT 1 AS present FROM conversation_submissions_v1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND completed = 1 LIMIT 1`,
      )
      .get(...identityValues(scope));
    if (completedConversation)
      conflict("completed conversation submissions cannot start another effect");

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

export function recordResult(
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
