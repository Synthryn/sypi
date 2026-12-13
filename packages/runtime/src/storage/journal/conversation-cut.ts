import {
  compactionProjection,
  compactionProjectionKey,
  replayableOpaque,
  readLatestCompaction,
  replacedCompactionSequences,
  applyCompactionCommand,
  type CompactionCheckpoint,
} from "../compaction.ts";
import {
  conversationCutLimits,
  type ConversationCutRequest,
  type ConversationScope,
  type StoredConversationCut,
  type StoredConversationRecord,
} from "../conversation.ts";
import { contextCutPoints, droppedContextSequences } from "../session-context.ts";
import { EFFECT_DISPATCH_INDEX, QUEUE_DISPATCH_INDEX } from "./schema.ts";
import {
  MAX_CONVERSATION_BYTES,
  MAX_CONVERSATION_RECORDS,
  assertConversationScope,
  assertNoUnknownConversationEffect,
  conversationScopeValues,
  conversationSequence,
  ensureConversationSubmission,
  mapConversationRecord,
} from "./conversation-records.ts";
import { type Database, type RawConversationCut, type RawConversationRecord } from "./types.ts";
import { conflict, findSubmission, transaction, validSequence } from "./events.ts";

export function readConversationCut(
  database: Database,
  scope: ConversationScope,
  requestId: string,
): StoredConversationCut | undefined {
  const row = database
    .prepare(
      `SELECT provider_id, account_binding_id, sequence, record_sequences_json
       FROM conversation_cuts_v1
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
         AND submission_id = ? AND profile_id = ? AND request_id = ?`,
    )
    .get(...conversationScopeValues(scope), requestId) as RawConversationCut | undefined;
  if (!row) return undefined;
  if (Buffer.byteLength(row.record_sequences_json) > MAX_CONVERSATION_RECORDS * 132) {
    throw new Error("stored conversation request cut exceeds its identity limit");
  }
  let recordSequences: unknown;
  try {
    recordSequences = JSON.parse(row.record_sequences_json) as unknown;
  } catch {
    throw new Error("stored conversation request cut identity is invalid");
  }
  if (
    !Array.isArray(recordSequences) ||
    recordSequences.length > MAX_CONVERSATION_RECORDS ||
    recordSequences.some((sequence) => typeof sequence !== "string" || !validSequence(sequence)) ||
    new Set(recordSequences).size !== recordSequences.length
  ) {
    throw new Error("stored conversation request cut identity is invalid");
  }
  const sequences = recordSequences as string[];
  const rows =
    sequences.length === 0
      ? []
      : (database
          .prepare(
            `SELECT sequence, runtime_id, history_id, session_id, client_id, profile_id,
              submission_id, record_id, kind, effect_id, content_json, provider_id, account_binding_id, opaque_json
             FROM conversation_records_v1 WHERE sequence IN (${sequences.map(() => "?").join(", ")})
             ORDER BY length(sequence), sequence`,
          )
          .all(...sequences) as unknown as RawConversationRecord[]);
  if (rows.length !== sequences.length) {
    throw new Error("stored conversation request cut is incomplete");
  }
  const bySequence = new Map(rows.map((record) => [record.sequence, record]));
  const records: StoredConversationRecord[] = [];
  let totalBytes = 0;
  for (const sequence of sequences) {
    const record = bySequence.get(sequence);
    if (
      !record ||
      record.runtime_id !== scope.identity.runtimeId ||
      record.history_id !== scope.identity.historyId ||
      record.session_id !== scope.identity.sessionId
    ) {
      throw new Error("stored conversation request cut crossed its session boundary");
    }
    totalBytes += Buffer.byteLength(record.content_json);
    if (record.opaque_json !== null) totalBytes += Buffer.byteLength(record.opaque_json);
    if (totalBytes > MAX_CONVERSATION_BYTES) {
      throw new Error("stored conversation request cut exceeds its byte limit");
    }
    records.push(mapConversationRecord(record));
  }
  const checkpoint = compactionProjection(database, scope, requestId);
  return {
    scope,
    requestId,
    providerId: row.provider_id,
    accountBindingId: row.account_binding_id,
    sequence: row.sequence,
    recordSequences: sequences,
    records,
    ...(checkpoint === undefined ? {} : { checkpoint }),
  };
}

export function captureConversationCut(
  database: Database,
  request: ConversationCutRequest,
): StoredConversationCut {
  return transaction(database, () => {
    assertConversationScope(request.scope);
    if (
      typeof request.requestId !== "string" ||
      request.requestId.length === 0 ||
      request.requestId.length > 256 ||
      request.requestId.includes("\0") ||
      typeof request.providerId !== "string" ||
      request.providerId.length === 0 ||
      request.providerId.length > 256 ||
      request.providerId.includes("\0") ||
      typeof request.accountBindingId !== "string" ||
      request.accountBindingId.length === 0 ||
      request.accountBindingId.length > 256 ||
      request.accountBindingId.includes("\0")
    ) {
      throw new TypeError("conversation request cut identity is invalid");
    }
    const existing = readConversationCut(database, request.scope, request.requestId);
    if (existing) {
      if (
        existing.providerId !== request.providerId ||
        existing.accountBindingId !== request.accountBindingId
      ) {
        conflict("conversation request identity was already captured for another provider account");
      }
      return existing;
    }

    const current = ensureConversationSubmission(database, request.scope);
    if (current.completed !== 0)
      conflict("completed conversation submissions cannot start another request");
    const journalSubmission = findSubmission(database, request.scope);
    if (!journalSubmission || journalSubmission.admission_sequence !== current.admission_sequence) {
      throw new Error("conversation submission no longer matches its journal admission");
    }
    if (!validSequence(current.admission_sequence)) {
      throw new Error("conversation submission admission sequence is invalid");
    }
    assertNoUnknownConversationEffect(database, request.scope);

    // Stop can reorder admissions; later cuts retain the submission's first durable dispatch boundary.
    // Admission order only guards legacy entries with no durable start evidence or unstarted queue row.
    const incompletePredecessor = database
      .prepare(
        `WITH current_start AS (
           SELECT sequence FROM (
             SELECT sequence FROM (
               SELECT sequence FROM journal_queue_events_v3 INDEXED BY ${QUEUE_DISPATCH_INDEX}
               WHERE admission_sequence = ? AND state = 'running'
               ORDER BY length(sequence), sequence LIMIT 1
             )
             UNION ALL
             SELECT intent_sequence AS sequence FROM (
               SELECT intent_sequence FROM journal_effects INDEXED BY ${EFFECT_DISPATCH_INDEX}
               WHERE runtime_id = ? AND history_id = ? AND session_id = ?
                 AND client_id = ? AND submission_id = ?
               ORDER BY length(intent_sequence), intent_sequence LIMIT 1
             )
           ) ORDER BY length(sequence), sequence LIMIT 1
         )
         SELECT 1 AS present
         FROM journal_submissions AS prior
         LEFT JOIN current_start AS boundary ON 1 = 1
         LEFT JOIN conversation_submissions_v1 AS conversation
           ON conversation.runtime_id = prior.runtime_id
          AND conversation.history_id = prior.history_id
          AND conversation.session_id = prior.session_id
          AND conversation.client_id = prior.client_id
          AND conversation.submission_id = prior.submission_id
         WHERE prior.runtime_id = ? AND prior.history_id = ? AND prior.session_id = ?
           AND NOT (prior.client_id = ? AND prior.submission_id = ?)
           AND (conversation.submission_id IS NULL OR conversation.completed != 1)
           AND (
             (
               SELECT (boundary.sequence IS NULL OR
                       length(started.sequence) < length(boundary.sequence) OR
                       (length(started.sequence) = length(boundary.sequence)
                        AND started.sequence < boundary.sequence))
               FROM journal_queue_events_v3 AS started INDEXED BY ${QUEUE_DISPATCH_INDEX}
               WHERE started.admission_sequence = prior.admission_sequence
                 AND started.state = 'running'
               ORDER BY length(started.sequence), started.sequence LIMIT 1
             )
             OR (
               SELECT (boundary.sequence IS NULL OR
                       length(effect.intent_sequence) < length(boundary.sequence) OR
                       (length(effect.intent_sequence) = length(boundary.sequence)
                        AND effect.intent_sequence < boundary.sequence))
               FROM journal_effects AS effect INDEXED BY ${EFFECT_DISPATCH_INDEX}
               WHERE effect.runtime_id = prior.runtime_id
                 AND effect.history_id = prior.history_id
                 AND effect.session_id = prior.session_id
                 AND effect.client_id = prior.client_id
                 AND effect.submission_id = prior.submission_id
               ORDER BY length(effect.intent_sequence), effect.intent_sequence LIMIT 1
             )
             OR (
               (length(prior.admission_sequence) < length(?) OR
                (length(prior.admission_sequence) = length(?) AND prior.admission_sequence < ?))
               AND NOT EXISTS (
                 SELECT 1 FROM journal_queue_v3 AS unstarted
                 WHERE unstarted.admission_sequence = prior.admission_sequence
                   AND unstarted.state IN ('removed', 'suspended', 'queued')
               )
               AND NOT EXISTS (
                 SELECT 1 FROM journal_queue_events_v3 AS admitted_start
                   INDEXED BY ${QUEUE_DISPATCH_INDEX}
                 WHERE admitted_start.admission_sequence = prior.admission_sequence
                   AND admitted_start.state = 'running'
               )
               AND NOT EXISTS (
                 SELECT 1 FROM journal_effects AS admitted_effect
                   INDEXED BY ${EFFECT_DISPATCH_INDEX}
                 WHERE admitted_effect.runtime_id = prior.runtime_id
                   AND admitted_effect.history_id = prior.history_id
                   AND admitted_effect.session_id = prior.session_id
                   AND admitted_effect.client_id = prior.client_id
                   AND admitted_effect.submission_id = prior.submission_id
               )
             )
           )
         LIMIT 1`,
      )
      .get(
        current.admission_sequence,
        request.scope.identity.runtimeId,
        request.scope.identity.historyId,
        request.scope.identity.sessionId,
        request.scope.clientId,
        request.scope.submissionId,
        request.scope.identity.runtimeId,
        request.scope.identity.historyId,
        request.scope.identity.sessionId,
        request.scope.clientId,
        request.scope.submissionId,
        current.admission_sequence,
        current.admission_sequence,
        current.admission_sequence,
      );
    if (incompletePredecessor) {
      conflict("conversation request cut is unavailable until every earlier submission completes");
    }

    const highWater = conversationSequence(database);
    const latest = readLatestCompaction(database, request.scope);
    // Provider items another account or model cannot read: the history they replaced is sent as it was.
    const latestCheckpoint =
      latest?.opaque !== undefined &&
      replayableOpaque(latest, {
        providerId: request.providerId,
        accountBindingId: request.accountBindingId,
        model: request.model ?? latest.plan.model,
      }) === undefined
        ? undefined
        : latest;
    const checkpoint =
      latestCheckpoint?.plan.boundary === "next-run" &&
      latestCheckpoint.plan.scope.submissionId === request.scope.submissionId
        ? latestCheckpoint.plan.parentId === null
          ? undefined
          : (applyCompactionCommand(database, {
              kind: "read",
              scope: request.scope,
              id: latestCheckpoint.plan.parentId,
            }) as CompactionCheckpoint | undefined)
        : latestCheckpoint;
    const replacedSequences = replacedCompactionSequences(database, request.scope, checkpoint);
    // A summary of turns the person cleared (or dropped the summary itself) is not sent.
    const { cleared, summaryOff } = contextCutPoints(database, request.scope.identity);
    const shown =
      checkpoint !== undefined &&
      BigInt(checkpoint.plan.sourceSequence) > BigInt(cleared) &&
      BigInt(checkpoint.plan.sourceSequence) > BigInt(summaryOff)
        ? checkpoint
        : undefined;
    const limits = conversationCutLimits(request.requestId);
    const cohort = `FROM conversation_records_v1 AS record
         JOIN conversation_submissions_v1 AS submission
           ON submission.runtime_id = record.runtime_id
          AND submission.history_id = record.history_id
          AND submission.session_id = record.session_id
          AND submission.client_id = record.client_id
          AND submission.submission_id = record.submission_id
          AND submission.profile_id = record.profile_id
         JOIN conversation_records_v1 AS user
           ON user.runtime_id = record.runtime_id
          AND user.history_id = record.history_id
          AND user.session_id = record.session_id
          AND user.client_id = record.client_id
          AND user.submission_id = record.submission_id
          AND user.profile_id = record.profile_id
          AND user.kind = 'user-message' AND user.record_id NOT LIKE 'continuation-%'
         WHERE record.runtime_id = ? AND record.history_id = ? AND record.session_id = ? AND
           (length(record.sequence) < length(?) OR
            (length(record.sequence) = length(?) AND record.sequence <= ?))
           AND (record.client_id = ? AND record.submission_id = ? OR submission.completed = 1)
           AND NOT (submission.completed = 1 AND (length(record.sequence) < length(?) OR
            (length(record.sequence) = length(?) AND record.sequence <= ?)))
           AND record.sequence NOT IN (SELECT value FROM json_each(?))
         ORDER BY length(user.sequence), user.sequence, length(record.sequence), record.sequence LIMIT ?`;
    const parameters = [
      request.scope.identity.runtimeId,
      request.scope.identity.historyId,
      request.scope.identity.sessionId,
      highWater,
      highWater,
      highWater,
      request.scope.clientId,
      request.scope.submissionId,
      cleared,
      cleared,
      cleared,
      JSON.stringify([
        ...replacedSequences,
        ...droppedContextSequences(database, request.scope.identity),
      ]),
      limits.records + 1,
    ];
    // SQLite measures UTF-8 bytes before any payload rows enter JavaScript.
    const sizes = database
      .prepare(
        `SELECT count(*) AS records, coalesce(sum(bytes), 0) AS bytes
         FROM (SELECT length(CAST(record.content_json AS BLOB)) +
           coalesce(length(CAST(record.opaque_json AS BLOB)), 0) AS bytes ${cohort})`,
      )
      .get(...parameters) as { records: number; bytes: number };
    if (sizes.records > limits.records)
      throw new RangeError("conversation request cut exceeds its record limit");
    if (sizes.bytes > limits.bytes)
      throw new RangeError("conversation request cut exceeds its byte limit");
    const recordRows = database
      .prepare(
        `SELECT record.sequence, record.runtime_id, record.history_id, record.session_id,
        record.client_id, record.profile_id, record.submission_id, record.record_id,
        record.kind, record.effect_id, record.content_json, record.provider_id,
        record.account_binding_id, record.opaque_json ${cohort}`,
      )
      .all(...parameters) as unknown as RawConversationRecord[];
    if (
      !recordRows.some(
        (record) =>
          record.client_id === request.scope.clientId &&
          record.submission_id === request.scope.submissionId &&
          record.kind === "user-message",
      )
    ) {
      throw new Error("conversation request cut has no submitted user message");
    }
    const totalBytes = sizes.bytes;
    // Oversized preparation is ephemeral: never persist or dispatch an over-limit cut.
    if (recordRows.length > MAX_CONVERSATION_RECORDS || totalBytes > MAX_CONVERSATION_BYTES) {
      return {
        scope: request.scope,
        requestId: request.requestId,
        providerId: request.providerId,
        accountBindingId: request.accountBindingId,
        sequence: highWater,
        recordSequences: recordRows.map((record) => record.sequence),
        records: recordRows.map(mapConversationRecord),
        ...(shown === undefined ? {} : { checkpoint: shown }),
      };
    }
    const recordSequences = recordRows.map((record) => record.sequence);
    database
      .prepare(
        `INSERT INTO conversation_cuts_v1 (
          runtime_id, history_id, session_id, client_id, submission_id, profile_id,
          request_id, provider_id, account_binding_id, sequence, record_sequences_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ...conversationScopeValues(request.scope),
        request.requestId,
        request.providerId,
        request.accountBindingId,
        highWater,
        JSON.stringify(recordSequences),
      );
    database
      .prepare("INSERT INTO context_projections_v6(projection_key, checkpoint_id) VALUES (?, ?)")
      .run(compactionProjectionKey(request.scope, request.requestId), shown?.plan.id ?? null);
    const cut = readConversationCut(database, request.scope, request.requestId);
    if (!cut) throw new Error("conversation request cut insert failed");
    return cut;
  });
}
