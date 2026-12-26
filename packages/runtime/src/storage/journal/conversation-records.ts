import {
  decodeAssistantText,
  decodeToolCard,
  conversationSegmentLimit,
  CREDENTIAL_ECHO_EFFECT,
  IMPORTED_BINDING,
  type ConversationSegment,
  type ConversationScope,
  type ConversationWrite,
  type StoredConversationRecord,
} from "../conversation.ts";
import {
  type ConversationCompletion,
  type Database,
  type EffectOutcome,
  type RawConversationRecord,
  type RawConversationSubmission,
  type RawSequence,
} from "./types.ts";
import { conflict, findSubmission, identityValues, transaction } from "./events.ts";
import { validSequenceCut, validIdentifier } from "./validators.ts";

export const MAX_CONVERSATION_RECORDS = 128;

export const MAX_CONVERSATION_BYTES = 4 * 1_048_576;

export function conversationScopeValues(scope: ConversationScope): readonly string[] {
  return [...identityValues(scope), scope.profileId];
}

export function assertConversationScope(scope: ConversationScope): void {
  const fields = [...identityValues(scope), scope.profileId];
  if (fields.some((value) => !validIdentifier(value))) {
    throw new TypeError("conversation identity is invalid");
  }
}

function conversationSubmission(
  database: Database,
  scope: ConversationScope,
): RawConversationSubmission | undefined {
  const row = database
    .prepare(
      `SELECT profile_id, admission_sequence, completed FROM conversation_submissions_v1
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ?`,
    )
    .get(...identityValues(scope)) as RawConversationSubmission | undefined;
  if (row && row.profile_id !== scope.profileId) {
    conflict("conversation submission is already bound to another profile");
  }
  return row;
}

export function ensureConversationSubmission(
  database: Database,
  scope: ConversationScope,
): RawConversationSubmission {
  assertConversationScope(scope);
  const journalSubmission = findSubmission(database, scope);
  if (!journalSubmission) throw new Error("conversation submission is not admitted");
  const existing = conversationSubmission(database, scope);
  if (existing) {
    if (existing.admission_sequence !== journalSubmission.admission_sequence) {
      throw new Error("conversation submission sequence does not match its journal admission");
    }
    return existing;
  }
  database
    .prepare(
      `INSERT INTO conversation_submissions_v1 (
        runtime_id, history_id, session_id, client_id, submission_id,
        profile_id, admission_sequence, completed
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .run(...identityValues(scope), scope.profileId, journalSubmission.admission_sequence);
  return {
    profile_id: scope.profileId,
    admission_sequence: journalSubmission.admission_sequence,
    completed: 0,
  };
}

export function conversationSequence(database: Database): string {
  const row = database
    .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
    .get() as RawSequence | undefined;
  if (!row || !validSequenceCut(row.value)) {
    throw new Error("conversation sequence metadata is invalid");
  }
  return row.value;
}

function nextConversationSequence(database: Database): string {
  const next = (BigInt(conversationSequence(database)) + 1n).toString();
  if (!validSequenceCut(next)) throw new RangeError("conversation sequence exhausted");
  return next;
}

function advanceConversationSequence(database: Database, sequence: string): void {
  const updated = database
    .prepare("UPDATE conversation_meta_v1 SET value = ? WHERE key = 'last_sequence'")
    .run(sequence);
  if (updated.changes !== 1 && updated.changes !== 1n) {
    throw new Error("conversation sequence metadata is missing");
  }
}

export function mapConversationRecord(row: RawConversationRecord): StoredConversationRecord {
  return {
    scope: {
      identity: {
        runtimeId: row.runtime_id,
        historyId: row.history_id,
        sessionId: row.session_id,
      },
      clientId: row.client_id,
      profileId: row.profile_id,
      submissionId: row.submission_id,
    },
    recordId: row.record_id,
    kind: row.kind,
    effectId: row.effect_id,
    sequence: row.sequence,
    contentJson: row.content_json,
    providerId: row.provider_id,
    accountBindingId: row.account_binding_id,
    opaqueJson: row.opaque_json,
  };
}

function findConversationRecord(
  database: Database,
  scope: ConversationScope,
  recordId: string,
): RawConversationRecord | undefined {
  return database
    .prepare(
      `SELECT sequence, runtime_id, history_id, session_id, client_id, profile_id,
        submission_id, record_id, kind, effect_id, content_json, provider_id, account_binding_id, opaque_json
       FROM conversation_records_v1
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
         AND submission_id = ? AND profile_id = ? AND record_id = ?`,
    )
    .get(...conversationScopeValues(scope), recordId) as RawConversationRecord | undefined;
}

export function readLatestAssistantText(
  database: Database,
  scope: ConversationScope,
): string | undefined {
  assertConversationScope(scope);
  const submission = conversationSubmission(database, scope);
  const admission = findSubmission(database, scope);
  if (!submission || !admission) return undefined;
  if (submission.admission_sequence !== admission.admission_sequence) {
    throw new Error("conversation submission sequence does not match its journal admission");
  }
  const row = database
    .prepare(
      `SELECT content_json FROM conversation_records_v1
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
       AND submission_id = ? AND profile_id = ? AND kind = 'assistant-message'
     ORDER BY length(sequence) DESC, sequence DESC LIMIT 1`,
    )
    .get(...conversationScopeValues(scope)) as { readonly content_json: string } | undefined;
  return row === undefined ? undefined : decodeAssistantText(row.content_json);
}

/** The latest records of a submission that a transcript shows, oldest first: each round's non-empty text and each tool result's call. */
export function readConversationSegments(
  database: Database,
  scope: ConversationScope,
): ConversationSegment[] {
  assertConversationScope(scope);
  if (!conversationSubmission(database, scope) || !findSubmission(database, scope)) return [];
  const rows = database
    .prepare(
      `SELECT sequence, kind, effect_id, content_json, account_binding_id, opaque_json
     FROM conversation_records_v1
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
       AND submission_id = ? AND profile_id = ? AND kind IN ('assistant-message', 'tool-result')
     ORDER BY length(sequence) DESC, sequence DESC LIMIT ?`,
    )
    .all(...conversationScopeValues(scope), conversationSegmentLimit) as {
    readonly sequence: string;
    readonly kind: "assistant-message" | "tool-result";
    readonly effect_id: string | null;
    readonly content_json: string;
    readonly account_binding_id: string | null;
    readonly opaque_json: string | null;
  }[];
  const segments: ConversationSegment[] = [];
  for (const row of rows.toReversed()) {
    if (row.kind === "tool-result") {
      if (row.effect_id === null) continue;
      const card =
        row.account_binding_id === IMPORTED_BINDING && row.opaque_json !== null
          ? decodeToolCard(JSON.parse(row.opaque_json))
          : undefined;
      segments.push({
        sequence: row.sequence,
        kind: "tool-result",
        effectId: row.effect_id,
        ...(card === undefined ? {} : { card }),
      });
      continue;
    }
    const text = decodeAssistantText(row.content_json);
    if (text.length > 0) segments.push({ sequence: row.sequence, kind: "assistant-message", text });
  }
  return segments;
}

function sameConversationWrite(row: RawConversationRecord, write: ConversationWrite): boolean {
  return (
    row.kind === write.kind &&
    row.effect_id === write.effectId &&
    row.content_json === write.contentJson &&
    row.provider_id === write.providerId &&
    row.account_binding_id === write.accountBindingId &&
    row.opaque_json === write.opaqueJson
  );
}

/**
 * A result that may be stored without a journal receipt: a refusal made before any effect was
 * journaled. Every tool journals its intent before it acts, and such a call has a row that needs
 * its own result, so `rejected` and `stale` here never stand for work that happened.
 */
export function isNoEffectRefusal(contentJson: string): boolean {
  let content: unknown;
  try {
    content = JSON.parse(contentJson) as unknown;
  } catch {
    return false;
  }
  if (content === null || typeof content !== "object" || Array.isArray(content)) return false;
  const result = content as Record<string, unknown>;
  if (result["status"] === "rejected") {
    const keys = result["forbidden"] === true ? 3 : 2;
    return Object.keys(result).length === keys && typeof result["reason"] === "string";
  }
  if (result["status"] === "stale") {
    const revision = result["revision"];
    return (
      Object.keys(result).length === 2 &&
      typeof revision === "string" &&
      /^sha256:[0-9a-f]{64}$/u.test(revision)
    );
  }
  const detail = result["detail"];
  // A policy refusal may say why (a deny pattern, a bad working directory) so the model can correct it.
  const explained =
    Object.hasOwn(result, "detail") &&
    result["reason"] === "policy" &&
    typeof detail === "string" &&
    Buffer.byteLength(detail, "utf8") <= 4 * 1024 &&
    !detail.includes("\0");
  return (
    Object.keys(result).length === (explained ? 3 : 2) &&
    Object.hasOwn(result, "status") &&
    Object.hasOwn(result, "reason") &&
    result["status"] === "denied" &&
    (result["reason"] === "policy" ||
      result["reason"] === "revoked" ||
      result["reason"] === "stopped")
  );
}

export function appendConversationRecord(
  database: Database,
  write: ConversationWrite,
): StoredConversationRecord {
  return transaction(database, () => {
    assertConversationScope(write.scope);
    if (!validIdentifier(write.recordId)) {
      throw new TypeError("conversation record identity is invalid");
    }
    if (
      !(["user-message", "assistant-message", "tool-result"] as const).includes(write.kind) ||
      typeof write.contentJson !== "string" ||
      Buffer.byteLength(write.contentJson) > 1_048_576 ||
      (write.providerId !== null && typeof write.providerId !== "string") ||
      (write.accountBindingId !== null && typeof write.accountBindingId !== "string") ||
      (write.opaqueJson !== null && typeof write.opaqueJson !== "string") ||
      (write.effectId !== null && typeof write.effectId !== "string") ||
      (write.kind === "tool-result") !== (write.effectId !== null) ||
      (write.providerId === null) !== (write.accountBindingId === null) ||
      (write.providerId === null && write.opaqueJson !== null)
    ) {
      throw new TypeError("conversation record is invalid");
    }
    if (
      (write.providerId !== null && !validIdentifier(write.providerId)) ||
      (write.accountBindingId !== null && !validIdentifier(write.accountBindingId)) ||
      (write.opaqueJson !== null && Buffer.byteLength(write.opaqueJson) > 1_048_576)
    ) {
      throw new TypeError("conversation provider data is invalid");
    }

    const submission = ensureConversationSubmission(database, write.scope);
    if (write.kind === "tool-result") {
      const result = database
        .prepare(
          `SELECT result_sequence, outcome FROM journal_effects
           WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
             AND submission_id = ? AND effect_id = ?`,
        )
        .get(...identityValues(write.scope), write.effectId as string) as
        | { readonly result_sequence: string | null; readonly outcome: EffectOutcome | null }
        | undefined;
      if (result) {
        if (result.result_sequence === null || result.outcome === null) {
          conflict("tool result cannot be stored before its journaled effect has a known result");
        }
      } else if (!isNoEffectRefusal(write.contentJson)) {
        conflict("tool result without a journal receipt must be a no-effect refusal");
      }
    }

    const duplicate = findConversationRecord(database, write.scope, write.recordId);
    if (duplicate) {
      if (!sameConversationWrite(duplicate, write)) {
        conflict("conversation record identity was already stored with different content");
      }
      return mapConversationRecord(duplicate);
    }
    if (submission.completed !== 0) conflict("completed conversation submissions are immutable");
    // A plugin may keep a turn going with further user messages after its first reply.
    if (write.kind === "user-message" && !write.recordId.startsWith("continuation-")) {
      const existingUser = database
        .prepare(
          `SELECT 1 AS present FROM conversation_records_v1
           WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
             AND submission_id = ? AND profile_id = ? AND kind = 'user-message' LIMIT 1`,
        )
        .get(...conversationScopeValues(write.scope));
      if (existingUser) conflict("conversation submission already has its user message");
    }

    const totalBytes =
      Buffer.byteLength(write.contentJson) +
      (write.opaqueJson === null ? 0 : Buffer.byteLength(write.opaqueJson));
    if (totalBytes > 1_048_576) throw new RangeError("conversation record exceeds its byte limit");
    if (write.kind === "assistant-message" && write.providerId === null) {
      throw new TypeError("assistant conversation record requires provider/account provenance");
    }
    if (write.kind === "user-message" && write.providerId !== null) {
      throw new TypeError("user conversation record cannot contain provider data");
    }

    const sequence = nextConversationSequence(database);
    database
      .prepare(
        `INSERT INTO conversation_records_v1 (
          sequence, runtime_id, history_id, session_id, client_id, submission_id, profile_id,
          record_id, kind, effect_id, content_json, provider_id, account_binding_id, opaque_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sequence,
        ...identityValues(write.scope),
        write.scope.profileId,
        write.recordId,
        write.kind,
        write.effectId,
        write.contentJson,
        write.providerId,
        write.accountBindingId,
        write.opaqueJson,
      );
    advanceConversationSequence(database, sequence);
    const record = findConversationRecord(database, write.scope, write.recordId);
    if (!record) throw new Error("conversation record insert failed");
    return mapConversationRecord(record);
  });
}

// A user-stopped turn may close while its interrupted model request stays outcome-unknown; any
// other unresolved effect still blocks completion, unless the caller accepts unknown outcomes: the turn is
// over, and each call without a result is told to the model as "outcome unknown".
export function completeConversationSubmission(
  database: Database,
  scope: ConversationScope,
  interruptedEffectId?: string,
  acceptUnknown = false,
): ConversationCompletion {
  return transaction(database, () => {
    const submission = conversationSubmission(database, scope);
    if (!submission && acceptUnknown) return { completed: false };
    if (!submission) throw new Error("conversation submission has no stored user message");
    const journalSubmission = findSubmission(database, scope);
    if (
      !journalSubmission ||
      journalSubmission.admission_sequence !== submission.admission_sequence
    ) {
      throw new Error("conversation submission no longer matches its journal admission");
    }
    if (submission.completed !== 0) return { completed: false };
    const user = database
      .prepare(
        `SELECT 1 AS present FROM conversation_records_v1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND profile_id = ? AND kind = 'user-message' LIMIT 1`,
      )
      .get(...conversationScopeValues(scope));
    if (!user) throw new Error("conversation submission has no stored user message");
    const unresolvedEffect = database
      .prepare(
        `SELECT 1 AS present FROM journal_effects
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND outcome IS NULL AND effect_id IS NOT ? LIMIT 1`,
      )
      .get(...identityValues(scope), interruptedEffectId ?? null);
    const echoed = database
      .prepare(
        `SELECT 1 AS present FROM journal_effects
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND effect_id = ?`,
      )
      .get(...identityValues(scope), CREDENTIAL_ECHO_EFFECT);
    if (echoed) conflict("conversation submission is fenced for an echoed credential");
    if (unresolvedEffect && !acceptUnknown)
      conflict("conversation submission has an effect with unknown outcome");
    const updated = database
      .prepare(
        `UPDATE conversation_submissions_v1 SET completed = 1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND profile_id = ? AND completed = 0`,
      )
      .run(...conversationScopeValues(scope));
    if (updated.changes !== 1 && updated.changes !== 1n) {
      throw new Error("conversation completion state changed unexpectedly");
    }
    return { completed: true };
  });
}

export function assertNoUnknownConversationEffect(
  database: Database,
  scope: ConversationScope,
): void {
  const unresolvedEffect = database
    .prepare(
      `SELECT 1 AS present FROM journal_effects
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
         AND submission_id = ? AND outcome IS NULL LIMIT 1`,
    )
    .get(...identityValues(scope));
  if (unresolvedEffect)
    conflict("conversation request cut cannot include an unknown effect outcome");
}
