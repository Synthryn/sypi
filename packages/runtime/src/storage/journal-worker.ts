import { silenceSqliteExperimentalWarning } from "../sqlite-warning.ts";
import type { HistoryPart, HistoryPosition, HistoryRead } from "../sessions/history-page.ts";
import {
  getSessionMetadata,
  createSessionCatalogSchema,
  SESSION_CATALOG_SCHEMA_OBJECTS,
  querySessionCatalog,
  sessionCatalogRevision,
  updateSessionMetadata,
  type SessionCatalogCohort,
  type SessionCatalogPosition,
} from "./session-catalog.ts";
import type {
  SessionCatalogQuery,
  SessionMetadataValues,
} from "../../../protocol/src/session-catalog.ts";
import {
  createChildSchema,
  recoverChildren,
  insertChildAdmission,
  applyChildStoreCommand,
  CHILD_SCHEMA_OBJECTS,
  type ChildAdmissionRecord,
  type ChildStoreCommand,
} from "./child-work.ts";
import {
  compactionProjection,
  compactionProjectionKey,
  readLatestCompaction,
  replacedCompactionSequences,
  applyCompactionCommand,
  createCompactionSchema,
  COMPACTION_SCHEMA_OBJECTS,
  type CompactionCheckpoint,
  type CompactionCommand,
} from "./compaction.ts";
import {
  applyGrantCommand,
  createGrantSchema,
  GRANT_TABLES,
  GRANT_SETTINGS_TABLE,
  createGrantSettingsSchema,
  type GrantStoreCommand,
} from "../permissions/grants.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts.ts";
import type { SkillSettingsSnapshot } from "../skills/settings.ts";
import { parentPort, workerData } from "node:worker_threads";
import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlValue } from "../../../protocol/src/session-contract.ts";
import { conversationTextLimits, type ConversationTextPart } from "./conversation-text.ts";
import { isConversationSearchQuery } from "./conversation-search.ts";
import {
  filterIdentifier,
  prepareSessionFilter,
  type SessionFilter,
} from "./session-filter-pages.ts";
import {
  decodeAssistantText,
  conversationCutLimits,
  conversationSegmentLimit,
  type ConversationSegment,
  type ConversationCutRequest,
  type ConversationRecordKind,
  type ConversationScope,
  type ConversationWrite,
  type StoredConversationCut,
  type StoredConversationRecord,
} from "./conversation.ts";
import {
  forkConversation,
  linkHandoff,
  readForkLinks,
  type ConversationForkInput,
} from "./conversation-fork.ts";

const SQLITE_VERSION = "3.51.3";
const SQLITE_SOURCE_ID =
  "2026-03-13 10:38:09 737ae4a34738ffa0c3ff7f9bb18df914dd1cad163f28fd6b6e114a344fe6d618";
const FORMAT = "journal-candidate-v1";
const INDEXED_FORMAT = "journal-candidate-v2-indexed";
const QUEUE_FORMAT = "journal-candidate-v3-queue";
const AUTHORITY_FORMAT = "journal-candidate-v4-authority";
const SETTINGS_FORMAT = "journal-candidate-v5-profile-settings";
const COMPACTION_FORMAT = "journal-candidate-v6-context";
const CHILD_FORMAT = "journal-candidate-v7-child-work";
const CONVERSATION_FORMAT = "conversation-records-v1";
const MAX_SEQUENCE_DIGITS = 128;
export const MAX_JOURNAL_DISCOVERY_RESULTS = 64;
const CATALOG_FORMAT = "journal-candidate-v8-session-catalogue";
const HISTORY_FORMAT = "journal-candidate-v9-history-paging";
const DISPATCH_FORMAT = "journal-candidate-v10-dispatch-evidence";
const JOURNAL_SCHEMA_VERSION = 10;
const QUEUE_DISPATCH_INDEX = "journal_queue_events_dispatch_v10";
const EFFECT_DISPATCH_INDEX = "journal_effects_dispatch_v10";
const HISTORY_INDEX = "conversation_records_display_sequence_v9";
const HISTORY_ANCHOR_INDEX = "conversation_records_display_anchor_v9";
const LATEST_ADMISSION_INDEX = "journal_submissions_session_latest_v1";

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
    database.exec(`CREATE INDEX ${QUEUE_DISPATCH_INDEX}
      ON journal_queue_events_v3(admission_sequence, length(sequence), sequence)
      WHERE state = 'running'`);
    database.exec(`CREATE INDEX ${EFFECT_DISPATCH_INDEX}
      ON journal_effects(runtime_id, history_id, session_id, client_id, submission_id,
        length(intent_sequence), intent_sequence)`);
    database.exec(`UPDATE journal_meta SET value = '${DISPATCH_FORMAT}' WHERE key = 'format'`);
  });
}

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

export interface RecordedSessionSummary {
  readonly identity: EventHistoryIdentity;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly completion: "completed" | "incomplete" | "unavailable";
}
const MAX_CONVERSATION_RECORDS = 128;
const MAX_CONVERSATION_BYTES = 4 * 1_048_576;
const CONVERSATION_TABLES = [
  "conversation_cuts_v1",
  "conversation_meta_v1",
  "conversation_records_v1",
  "conversation_submissions_v1",
] as const;
const CONVERSATION_INDEXES = [
  "conversation_records_session_profile_sequence_v1",
  "conversation_submissions_session_order_v1",
] as const;

export type EffectOutcome = "completed" | "failed" | "cancelled";
export type RecoveryState = "pending" | "outcome-unknown" | "completed" | "terminal";

export interface JournalDiscoverySubmission {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
}

export interface JournalDiscoveryBatch {
  readonly submissions: readonly JournalDiscoverySubmission[];
  readonly truncated: boolean;
}

interface JournalSubmissionPageRowRead {
  readonly clientId: string;
  readonly submissionId: string;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
}

interface JournalSubmissionPageRead {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string | null;
  readonly sequenceCut: string;
  readonly afterSequence: string | null;
  readonly submissions: readonly JournalSubmissionPageRowRead[];
}

export interface JournalSessionDiscoveryScope {
  readonly runtimeId: string;
  readonly historyId: string;
  /** null reads this private runtime owner's history across client instances. */
  readonly clientId: string | null;
}

export interface JournalSessionDiscoveryBatch {
  readonly sessions: readonly EventHistoryIdentity[];
  readonly truncated: boolean;
}

interface JournalSessionPageRead extends JournalSessionDiscoveryBatch {
  readonly sequenceCut: string;
}

export interface JournalScope {
  readonly identity: EventHistoryIdentity;
  readonly clientId: string;
  readonly submissionId: string;
}

export interface AdmissionMetadata {
  readonly admissionSequence: string;
  readonly completion: "completed" | "incomplete" | "unavailable";
  readonly profileId?: string;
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

export type JournalQueueState =
  | "queued"
  | "running"
  | "removed"
  | "suspended"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * V3 enqueues retain resolved settings, Skill snapshots and execution policy for manual Resume.
 * Auth settings contain credential references only, never credential bytes. Missing snapshots
 * refuse Resume; recovery never resolves replacement settings or automatically replays effects.
 */
export interface JournalFrozenSelection {
  readonly profile: ProfileAdmissionSnapshot;
  readonly skillSettingsSnapshot?: SkillSettingsSnapshot;
  readonly execution?: ControlValue;
}

/** Profile revisions are separate from account/workspace/generation references to avoid id collisions. */
export interface JournalEnqueue {
  readonly profileId: string;
  readonly message: ControlValue;
  readonly selectionRevision: string;
  readonly references: Readonly<Record<string, string>>;
  readonly profileRevisions?: Readonly<Record<string, string>>;
  readonly frozenSelection?: JournalFrozenSelection;
  readonly child?: ChildAdmissionRecord;
}

export interface JournalQueueReceipt {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly state: JournalQueueState;
  readonly version: string;
  readonly enqueue: JournalEnqueue;
  readonly terminalSequence: string | null;
}

export interface JournalApprovalReceipt {
  readonly scope: JournalScope;
  readonly admissionSequence: string;
  readonly approvalId: string;
  readonly targetDigest: string;
  readonly decision: "approved" | "denied" | "cancelled";
  readonly sequence: string;
}
export interface JournalSubmission {
  readonly scope: JournalScope;
  readonly payloadDigest: string;
  readonly admissionSequence: string;
  readonly recovery: RecoveryState;
  readonly effects: readonly JournalEffect[];
  readonly queue?: JournalQueueReceipt;
}

export interface ConversationCompletion {
  readonly completed: boolean;
}

export interface JournalTransition {
  readonly created: boolean;
  readonly sequence: string;
  readonly submission: JournalSubmission;
  readonly effect?: JournalEffect;
}

export type JournalCommand =
  | {
      readonly type: "session-metadata-read";
      readonly scope: JournalSessionDiscoveryScope;
      readonly identity: EventHistoryIdentity;
    }
  | {
      readonly type: "session-catalog-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly query: SessionCatalogQuery;
      readonly position: SessionCatalogPosition | null;
    }
  | {
      readonly type: "session-metadata-update";
      readonly scope: JournalSessionDiscoveryScope;
      readonly identity: EventHistoryIdentity;
      readonly expectedRevision: string;
      readonly values: SessionMetadataValues;
    }
  | { readonly type: "child-store"; readonly command: ChildStoreCommand }
  | { readonly type: "grant-store"; readonly command: GrantStoreCommand }
  | {
      readonly type: "latest-admission";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
    }
  | {
      readonly type: "session-filter-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly filter: SessionFilter;
      readonly sequenceCut: string | null;
      readonly afterSessionId: string | null;
    }
  | {
      readonly type: "conversation-admissions-page";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | {
      readonly type: "conversation-text-page";
      readonly scope: ConversationScope;
      readonly sequenceCut: string | null;
      readonly afterSequence: string;
      readonly offset: number;
    }
  | { readonly type: "conversation-fork"; readonly input: ConversationForkInput }
  | { readonly type: "conversation-fork-links" }
  | {
      readonly type: "conversation-handoff-link";
      readonly input: Parameters<typeof linkHandoff>[1];
    }
  | {
      readonly type: "conversation-history-page";
      readonly identity: EventHistoryIdentity;
      readonly profileId: string;
      readonly before: HistoryPosition | null;
      readonly limit: number;
      readonly beforeMessageId?: string;
    }
  | {
      readonly type: "conversation-message-search-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly query: string;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | {
      readonly type: "admit";
      readonly scope: JournalScope;
      readonly payloadDigest: string;
      readonly enqueue?: JournalEnqueue;
    }
  | { readonly type: "queue-read"; readonly scope: JournalScope }
  | { readonly type: "approval-read"; readonly scope: JournalScope }
  | {
      readonly type: "queue-page";
      readonly runtimeId: string;
      readonly historyId: string;
      readonly afterSequence: string;
    }
  | {
      readonly type: "queue-transition";
      readonly scope: JournalScope;
      readonly expectedVersion: string;
      readonly state: JournalQueueState;
      readonly revalidated: boolean;
    }
  | {
      readonly type: "approval-decision";
      readonly scope: JournalScope;
      readonly approvalId: string;
      readonly targetDigest: string;
      readonly decision: JournalApprovalReceipt["decision"];
    }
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
  | {
      readonly type: "user-read";
      readonly identity: EventHistoryIdentity;
      readonly submissionId: string;
    }
  | { readonly type: "read"; readonly scope: JournalScope }
  | { readonly type: "admission-metadata"; readonly scope: ConversationScope }
  | {
      readonly type: "discover";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
    }
  | {
      readonly type: "journal-submission-page";
      readonly identity: EventHistoryIdentity;
      readonly clientId: string | null;
      readonly sequenceCut: string | null;
      readonly afterSequence: string | null;
    }
  | { readonly type: "discover-sessions"; readonly scope: JournalSessionDiscoveryScope }
  | {
      readonly type: "discover-sessions-page";
      readonly scope: JournalSessionDiscoveryScope;
      readonly sequenceCut: string | null;
      readonly afterSessionId: string | null;
    }
  | { readonly type: "compaction"; readonly command: CompactionCommand }
  | { readonly type: "conversation-append"; readonly write: ConversationWrite }
  | {
      readonly type: "conversation-complete";
      readonly scope: ConversationScope;
      readonly interruptedEffectId?: string;
    }
  | { readonly type: "conversation-read-assistant-text"; readonly scope: ConversationScope }
  | { readonly type: "conversation-read-segments"; readonly scope: ConversationScope }
  | { readonly type: "conversation-capture-cut"; readonly request: ConversationCutRequest }
  | {
      readonly type: "conversation-read-cut";
      readonly scope: ConversationScope;
      readonly requestId: string;
    }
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

interface RawDiscoverySubmission {
  readonly client_id: string;
  readonly submission_id: string;
  readonly admission_sequence: string;
  readonly recovery: RecoveryState;
}

interface RawSequence {
  readonly value: string;
}

interface RawConversationSubmission {
  readonly profile_id: string;
  readonly admission_sequence: string;
  readonly completed: number;
}

interface RawConversationRecord {
  readonly sequence: string;
  readonly runtime_id: string;
  readonly history_id: string;
  readonly session_id: string;
  readonly client_id: string;
  readonly profile_id: string;
  readonly submission_id: string;
  readonly record_id: string;
  readonly kind: ConversationRecordKind;
  readonly effect_id: string | null;
  readonly content_json: string;
  readonly provider_id: string | null;
  readonly account_binding_id: string | null;
  readonly opaque_json: string | null;
}

interface RawConversationSearchMessage {
  readonly session_id: string;
  readonly submission_id: string;
  readonly profile_id: string;
  readonly admission_sequence: string;
  readonly message_sequence: string;
  readonly kind: "user-message" | "assistant-message";
  readonly content_json: string;
}

interface RawConversationCut {
  readonly provider_id: string;
  readonly account_binding_id: string;
  readonly sequence: string;
  readonly record_sequences_json: string;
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

function validSessionId(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}

const SUBMISSION_RECOVERY_SQL = `CASE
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

function readLatestAdmission(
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

function readAdmissionMetadata(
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

function discoverSessions(
  database: Database,
  scope: JournalSessionDiscoveryScope,
): JournalSessionDiscoveryBatch {
  checkSessionDiscoveryScope(scope);
  const rows = database
    .prepare(
      `SELECT DISTINCT session_id FROM journal_submissions
     WHERE runtime_id = ? AND history_id = ? AND client_id = coalesce(?, client_id)
     ORDER BY session_id COLLATE BINARY LIMIT ?`,
    )
    .all(
      scope.runtimeId,
      scope.historyId,
      scope.clientId,
      MAX_JOURNAL_DISCOVERY_RESULTS + 1,
    ) as unknown as { readonly session_id: string }[];
  return {
    sessions: rows.slice(0, MAX_JOURNAL_DISCOVERY_RESULTS).map((row) => ({
      runtimeId: scope.runtimeId,
      historyId: scope.historyId,
      sessionId: row.session_id,
    })),
    truncated: rows.length > MAX_JOURNAL_DISCOVERY_RESULTS,
  };
}

function checkSessionDiscoveryScope(scope: JournalSessionDiscoveryScope): void {
  if (
    scope === null ||
    typeof scope !== "object" ||
    Array.isArray(scope) ||
    Object.keys(scope).length !== 3 ||
    !["runtimeId", "historyId", "clientId"].every((key) => Object.hasOwn(scope, key)) ||
    [scope.runtimeId, scope.historyId].some((value) => !validSessionId(value)) ||
    (scope.clientId !== null && !validSessionId(scope.clientId))
  ) {
    throw new TypeError("journal session discovery scope is invalid");
  }
}

function compareSequences(left: string, right: string): number {
  return left.length === right.length
    ? Buffer.compare(Buffer.from(left), Buffer.from(right))
    : left.length - right.length;
}

function pageSessions(
  database: Database,
  scope: JournalSessionDiscoveryScope,
  sequenceCut: string | null,
  afterSessionId: string | null,
): JournalSessionPageRead {
  checkSessionDiscoveryScope(scope);
  const cut = sequenceCut ?? sequenceValue(database);
  if (
    !validSequence(cut) ||
    (sequenceCut === null ? afterSessionId !== null : !validSessionId(afterSessionId))
  ) {
    throw new TypeError("journal session page cursor is invalid");
  }
  if (sequenceCut !== null && compareSequences(cut, sequenceValue(database)) > 0) {
    throw new TypeError("journal session page cursor is from the future");
  }

  const rows = database
    .prepare(
      `SELECT session_id FROM journal_submissions
       WHERE runtime_id = ? AND history_id = ? AND client_id = coalesce(?, client_id)
         AND (length(admission_sequence) < length(?)
           OR (length(admission_sequence) = length(?)
             AND admission_sequence COLLATE BINARY <= ? COLLATE BINARY))
         AND (? IS NULL OR session_id COLLATE BINARY > ? COLLATE BINARY)
       GROUP BY session_id COLLATE BINARY
       ORDER BY session_id COLLATE BINARY LIMIT ?`,
    )
    .all(
      scope.runtimeId,
      scope.historyId,
      scope.clientId,
      cut,
      cut,
      cut,
      afterSessionId,
      afterSessionId,
      MAX_JOURNAL_DISCOVERY_RESULTS + 1,
    ) as unknown as { readonly session_id: string }[];
  return {
    sequenceCut: cut,
    sessions: rows.slice(0, MAX_JOURNAL_DISCOVERY_RESULTS).map((row) => ({
      runtimeId: scope.runtimeId,
      historyId: scope.historyId,
      sessionId: row.session_id,
    })),
    truncated: rows.length > MAX_JOURNAL_DISCOVERY_RESULTS,
  };
}

const invalidFilteredSessionIdentifierSQL = (column: string) =>
  `(typeof(${column}) <> 'text' OR sypi_session_filter_identifier_v1(CAST(${column} AS BLOB)) <> 1)`;

function sessionCatalogCohort(
  database: Database,
  scope: JournalSessionDiscoveryScope,
  sequenceCut: string | null,
  afterSessionId: string | null = null,
): SessionCatalogCohort {
  checkSessionDiscoveryScope(scope);
  if (Object.values(scope).some((id) => id !== null && !filterIdentifier(id)))
    throw new TypeError("invalid session filter scope");
  const cut = sequenceCut ?? sequenceValue(database);
  if (
    !validSequence(cut) ||
    (afterSessionId !== null && !filterIdentifier(afterSessionId)) ||
    (sequenceCut === null && afterSessionId !== null)
  )
    throw new TypeError("invalid session filter page cursor");
  if (compareSequences(cut, sequenceValue(database)) > 0)
    throw new TypeError("session filter page cursor is from the future");
  // SQLite TEXT length and patterns stop at NUL; validate every byte before cohort selection.
  database.function("sypi_session_filter_sequence_v1", { deterministic: true }, (value) =>
    value instanceof Uint8Array &&
    value.length >= 1 &&
    value.length <= MAX_SEQUENCE_DIGITS &&
    value[0] !== undefined &&
    value[0] >= 49 &&
    value[0] <= 57 &&
    value.every((byte) => byte >= 48 && byte <= 57)
      ? 1
      : 0,
  );
  const malformed = database
    .prepare(`SELECT 1 FROM journal_submissions
    WHERE runtime_id = ? AND history_id = ? AND client_id = coalesce(?, client_id) AND
      (typeof(admission_sequence) <> 'text' OR sypi_session_filter_sequence_v1(CAST(admission_sequence AS BLOB)) <> 1) LIMIT 1`)
    .get(scope.runtimeId, scope.historyId, scope.clientId);
  if (malformed) throw new Error("invalid filtered session metadata");
  const canonicalPresent =
    database
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_submissions_v1'",
      )
      .get() !== undefined;
  // Read bytes before SQLite/Node can replace corrupt UTF-8 with a valid replacement character.
  database.function("sypi_session_filter_identifier_v1", { deterministic: true }, (value) => {
    if (!(value instanceof Uint8Array)) return 0;
    try {
      return filterIdentifier(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value),
      )
        ? 1
        : 0;
    } catch {
      return 0;
    }
  });
  const args = [scope.runtimeId, scope.historyId, scope.clientId, cut.length, cut];
  const latest = `WITH latest AS (
    SELECT submission.*, ${SUBMISSION_RECOVERY_SQL} AS recovery
    FROM journal_submissions AS submission
    WHERE submission.runtime_id = ? AND submission.history_id = ? AND submission.client_id = coalesce(?, submission.client_id)
      AND (length(submission.admission_sequence), submission.admission_sequence COLLATE BINARY) <= (?, ?)
      AND NOT EXISTS (SELECT 1 FROM journal_submissions AS newer
        WHERE newer.runtime_id = submission.runtime_id AND newer.history_id = submission.history_id
          AND (submission.client_id = newer.client_id OR ? IS NULL) AND newer.session_id = submission.session_id
          AND (length(newer.admission_sequence), newer.admission_sequence COLLATE BINARY) <= (?, ?)
          AND (length(newer.admission_sequence), newer.admission_sequence COLLATE BINARY) >
            (length(submission.admission_sequence), submission.admission_sequence COLLATE BINARY))
  ), metadata AS (
    ${
      canonicalPresent
        ? `SELECT submission.session_id, submission.submission_id, submission.admission_sequence,
      canonical.profile_id, submission.recovery, canonical.submission_id AS canonical_id,
      canonical.admission_sequence AS canonical_sequence
    FROM latest AS submission LEFT JOIN conversation_submissions_v1 AS canonical
      ON canonical.runtime_id = submission.runtime_id AND canonical.history_id = submission.history_id
      AND canonical.client_id = submission.client_id AND canonical.session_id = submission.session_id
      AND canonical.submission_id = submission.submission_id`
        : `SELECT session_id, submission_id, admission_sequence,
      NULL AS profile_id, recovery, NULL AS canonical_id, NULL AS canonical_sequence FROM latest`
    }
  )`;
  // Validate before filtering: corrupt provenance must not disappear behind a filter.
  const invalid = database
    .prepare(`${latest} SELECT 1 FROM metadata WHERE
    ${invalidFilteredSessionIdentifierSQL("session_id")} OR ${invalidFilteredSessionIdentifierSQL("submission_id")}
    OR (canonical_id IS NOT NULL AND (canonical_sequence IS NOT admission_sequence OR ${invalidFilteredSessionIdentifierSQL("profile_id")})) LIMIT 1`)
    .get(...args, scope.clientId, cut.length, cut);
  if (invalid) throw new Error("invalid filtered session metadata");
  return { sql: latest, args: [...args, scope.clientId, cut.length, cut], sequenceCut: cut };
}

function pageFilteredSessions(
  database: Database,
  scope: JournalSessionDiscoveryScope,
  unverifiedFilter: SessionFilter,
  sequenceCut: string | null,
  afterSessionId: string | null,
) {
  const filter = prepareSessionFilter(unverifiedFilter);
  const {
    sql: latest,
    args,
    sequenceCut: cut,
  } = sessionCatalogCohort(database, scope, sequenceCut, afterSessionId);
  const rows = database
    .prepare(`${latest}
    SELECT session_id AS sessionId, submission_id AS submissionId, admission_sequence AS admissionSequence,
      profile_id AS profileId, recovery FROM metadata
    WHERE (? IS NULL OR profile_id COLLATE BINARY = ? COLLATE BINARY)
      AND (? IS NULL OR recovery = ?) AND (? IS NULL OR session_id COLLATE BINARY < ? COLLATE BINARY)
    ORDER BY session_id COLLATE BINARY DESC LIMIT 33`)
    .all(
      ...args,
      filter.profileId,
      filter.profileId,
      filter.recovery,
      filter.recovery,
      afterSessionId,
      afterSessionId,
    );
  return { sequenceCut: cut, sessions: rows };
}

function discoverSubmissions(
  database: Database,
  identity: EventHistoryIdentity,
  clientId: string | null,
): JournalDiscoveryBatch {
  const fields = [
    identity.runtimeId,
    identity.historyId,
    identity.sessionId,
    ...(clientId === null ? [] : [clientId]),
  ];
  if (
    fields.some(
      (value) =>
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 256 ||
        value.includes("\0"),
    )
  ) {
    throw new TypeError("journal discovery identity is invalid");
  }
  const rows = database
    .prepare(
      `SELECT submission.client_id, submission.submission_id, submission.admission_sequence,
         ${SUBMISSION_RECOVERY_SQL} AS recovery
       FROM journal_submissions AS submission
       WHERE submission.runtime_id = ? AND submission.history_id = ?
         AND submission.session_id = ? AND submission.client_id = coalesce(?, submission.client_id)
       ORDER BY length(submission.admission_sequence) DESC,
         submission.admission_sequence DESC, submission.submission_id DESC
       LIMIT ?`,
    )
    .all(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      clientId,
      MAX_JOURNAL_DISCOVERY_RESULTS + 1,
    ) as unknown as RawDiscoverySubmission[];
  const truncated = rows.length > MAX_JOURNAL_DISCOVERY_RESULTS;
  return {
    submissions: rows
      .slice(0, MAX_JOURNAL_DISCOVERY_RESULTS)
      .toReversed()
      .map((row) => ({
        scope: {
          identity: { ...identity },
          clientId: row.client_id,
          submissionId: row.submission_id,
        },
        admissionSequence: row.admission_sequence,
        recovery: row.recovery,
      })),
    truncated,
  };
}

function pageSubmissions(
  database: Database,
  identity: EventHistoryIdentity,
  clientId: string | null,
  sequenceCut: string | null,
  afterSequence: string | null,
): JournalSubmissionPageRead {
  const fields = [
    identity.runtimeId,
    identity.historyId,
    identity.sessionId,
    ...(clientId === null ? [] : [clientId]),
  ];
  if (
    fields.some(
      (value) =>
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 256 ||
        value.includes("\0"),
    )
  ) {
    throw new TypeError("journal submission page identity is invalid");
  }
  const cut = sequenceCut ?? sequenceValue(database);
  if (
    !validSequence(cut) ||
    (sequenceCut === null
      ? afterSequence !== null
      : afterSequence !== null && (afterSequence === "0" || !validSequence(afterSequence))) ||
    (afterSequence !== null && compareSequences(afterSequence, cut) > 0)
  ) {
    throw new TypeError("journal submission page cursor is invalid");
  }
  if (sequenceCut !== null && compareSequences(cut, sequenceValue(database)) > 0) {
    throw new TypeError("journal submission page cursor is from the future");
  }

  const rows = database
    .prepare(
      `SELECT submission.client_id, submission.submission_id, submission.admission_sequence,
         ${SUBMISSION_RECOVERY_SQL} AS recovery
       FROM journal_submissions AS submission
       WHERE submission.runtime_id = ? AND submission.history_id = ?
         AND submission.session_id = ? AND submission.client_id = coalesce(?, submission.client_id)
         AND (length(submission.admission_sequence) < length(?)
           OR (length(submission.admission_sequence) = length(?)
             AND submission.admission_sequence COLLATE BINARY <= ? COLLATE BINARY))
         AND (? IS NULL OR length(submission.admission_sequence) < length(?)
           OR (length(submission.admission_sequence) = length(?)
             AND submission.admission_sequence COLLATE BINARY < ? COLLATE BINARY))
       ORDER BY length(submission.admission_sequence) DESC,
         submission.admission_sequence COLLATE BINARY DESC,
         submission.submission_id COLLATE BINARY DESC
       LIMIT ?`,
    )
    .all(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      clientId,
      cut,
      cut,
      cut,
      afterSequence,
      afterSequence,
      afterSequence,
      afterSequence,
      MAX_JOURNAL_DISCOVERY_RESULTS + 1,
    ) as unknown as {
    readonly client_id: string;
    readonly submission_id: string;
    readonly admission_sequence: string;
    readonly recovery: RecoveryState;
  }[];
  return {
    identity: { ...identity },
    clientId,
    sequenceCut: cut,
    afterSequence,
    submissions: rows.map((row) => ({
      clientId: row.client_id,
      submissionId: row.submission_id,
      admissionSequence: row.admission_sequence,
      recovery: row.recovery,
    })),
  };
}

function readQueue(database: Database, scope: JournalScope): JournalQueueReceipt | undefined {
  const admission = findSubmission(database, scope);
  if (!admission) return undefined;
  const row = database
    .prepare("SELECT * FROM journal_queue_v3 WHERE admission_sequence = ?")
    .get(admission.admission_sequence) as
    | {
        enqueue_json: string;
        state: JournalQueueState;
        version: string;
        terminal_sequence: string | null;
      }
    | undefined;
  if (!row) return undefined;
  return {
    scope,
    admissionSequence: admission.admission_sequence,
    state: row.state,
    version: row.version,
    enqueue: JSON.parse(row.enqueue_json) as JournalEnqueue,
    terminalSequence: row.terminal_sequence,
  };
}

function advanceQueue(
  database: Database,
  receipt: JournalQueueReceipt,
  state: JournalQueueState,
): JournalQueueReceipt {
  const sequence = nextSequence(database);
  const terminal = ["removed", "completed", "failed", "cancelled"].includes(state)
    ? sequence
    : null;
  database
    .prepare(
      "UPDATE journal_queue_v3 SET state = ?, version = ?, terminal_sequence = ? WHERE admission_sequence = ? AND version = ?",
    )
    .run(state, sequence, terminal, receipt.admissionSequence, receipt.version);
  database
    .prepare("INSERT INTO journal_queue_events_v3 VALUES (?, ?, ?)")
    .run(sequence, receipt.admissionSequence, state);
  database.prepare("UPDATE journal_meta SET value = ? WHERE key = 'last_sequence'").run(sequence);
  return { ...receipt, state, version: sequence, terminalSequence: terminal };
}

function transitionQueue(
  database: Database,
  scope: JournalScope,
  expectedVersion: string,
  state: JournalQueueState,
  revalidated: boolean,
): JournalQueueReceipt {
  return transaction(database, () => {
    const prior = readQueue(database, scope);
    if (!prior || prior.version !== expectedVersion) conflict("queue version conflict");
    const allowed =
      prior.state === "queued"
        ? ["running", "removed", "suspended"].includes(state)
        : prior.state === "suspended"
          ? state === "removed" || (state === "queued" && revalidated)
          : prior.state === "running" && ["completed", "failed", "cancelled"].includes(state);
    if (!allowed) conflict("queue transition is not permitted");
    return advanceQueue(database, prior, state);
  });
}

function suspendQueuedAdmissions(database: Database): void {
  transaction(database, () => {
    const rows = database
      .prepare(`SELECT runtime_id, history_id, session_id, client_id, submission_id
      FROM journal_submissions JOIN journal_queue_v3 USING(admission_sequence) WHERE state = 'queued'
      ORDER BY length(admission_sequence), admission_sequence`)
      .all() as {
      runtime_id: string;
      history_id: string;
      session_id: string;
      client_id: string;
      submission_id: string;
    }[];
    for (const row of rows) {
      const scope = {
        identity: {
          runtimeId: row.runtime_id,
          historyId: row.history_id,
          sessionId: row.session_id,
        },
        clientId: row.client_id,
        submissionId: row.submission_id,
      };
      const receipt = readQueue(database, scope);
      if (!receipt) throw new Error("queued admission disappeared during recovery");
      advanceQueue(database, receipt, "suspended");
    }
  });
}

function decideApproval(
  database: Database,
  command: Extract<JournalCommand, { type: "approval-decision" }>,
): JournalApprovalReceipt {
  return transaction(database, () => {
    const admission = findSubmission(database, command.scope);
    if (!admission) conflict("approval submission is not admitted");
    const prior = database
      .prepare(
        "SELECT * FROM journal_approvals_v3 WHERE admission_sequence = ? AND approval_id = ?",
      )
      .get(admission.admission_sequence, command.approvalId) as
      | {
          target_digest: string;
          decision: JournalApprovalReceipt["decision"];
          sequence: string;
        }
      | undefined;
    if (
      prior &&
      (prior.target_digest !== command.targetDigest || prior.decision !== command.decision)
    )
      conflict("approval decision conflict");
    const sequence = prior?.sequence ?? nextSequence(database);
    if (!prior) {
      const queue = readQueue(database, command.scope);
      if (queue && queue.state !== "running") conflict("approval submission is not running");
      database
        .prepare("INSERT INTO journal_approvals_v3 VALUES (?, ?, ?, ?, ?)")
        .run(
          admission.admission_sequence,
          command.approvalId,
          command.targetDigest,
          command.decision,
          sequence,
        );
      database
        .prepare("UPDATE journal_meta SET value = ? WHERE key = 'last_sequence'")
        .run(sequence);
    }
    return {
      scope: command.scope,
      admissionSequence: admission.admission_sequence,
      approvalId: command.approvalId,
      targetDigest: command.targetDigest,
      decision: command.decision,
      sequence,
    };
  });
}

function submit(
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

function conversationScopeValues(scope: ConversationScope): readonly string[] {
  return [...identityValues(scope), scope.profileId];
}

function assertConversationScope(scope: ConversationScope): void {
  const fields = [...identityValues(scope), scope.profileId];
  if (
    fields.some(
      (value) =>
        typeof value !== "string" ||
        value.length === 0 ||
        value.length > 256 ||
        value.includes("\0"),
    )
  ) {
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

function ensureConversationSubmission(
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

function conversationSequence(database: Database): string {
  const row = database
    .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
    .get() as RawSequence | undefined;
  if (!row || !validSequence(row.value)) {
    throw new Error("conversation sequence metadata is invalid");
  }
  return row.value;
}

function nextConversationSequence(database: Database): string {
  const next = (BigInt(conversationSequence(database)) + 1n).toString();
  if (!validSequence(next)) throw new RangeError("conversation sequence exhausted");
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

function mapConversationRecord(row: RawConversationRecord): StoredConversationRecord {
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

function readLatestAssistantText(database: Database, scope: ConversationScope): string | undefined {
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
function readConversationSegments(
  database: Database,
  scope: ConversationScope,
): ConversationSegment[] {
  assertConversationScope(scope);
  if (!conversationSubmission(database, scope) || !findSubmission(database, scope)) return [];
  const rows = database
    .prepare(
      `SELECT sequence, kind, effect_id, content_json FROM conversation_records_v1
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
       AND submission_id = ? AND profile_id = ? AND kind IN ('assistant-message', 'tool-result')
     ORDER BY length(sequence) DESC, sequence DESC LIMIT ?`,
    )
    .all(...conversationScopeValues(scope), conversationSegmentLimit) as {
    readonly sequence: string;
    readonly kind: "assistant-message" | "tool-result";
    readonly effect_id: string | null;
    readonly content_json: string;
  }[];
  const segments: ConversationSegment[] = [];
  for (const row of rows.toReversed()) {
    if (row.kind === "tool-result") {
      if (row.effect_id !== null)
        segments.push({ sequence: row.sequence, kind: "tool-result", effectId: row.effect_id });
      continue;
    }
    const text = decodeAssistantText(row.content_json);
    if (text.length > 0) segments.push({ sequence: row.sequence, kind: "assistant-message", text });
  }
  return segments;
}

function readConversationAdmissionsPage(
  database: Database,
  command: Extract<JournalCommand, { type: "conversation-admissions-page" }>,
) {
  const { identity, clientId, afterSequence } = command;
  const latest = sequenceValue(database);
  const sequenceCut = command.sequenceCut ?? latest;
  if (
    !validSequence(sequenceCut) ||
    BigInt(sequenceCut) > BigInt(latest) ||
    (afterSequence !== null &&
      (!validSequence(afterSequence) ||
        afterSequence === "0" ||
        BigInt(afterSequence) > BigInt(sequenceCut)))
  )
    throw new TypeError("invalid conversation admission position");
  const present = database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_submissions_v1'",
    )
    .get();
  const rows =
    present === undefined
      ? []
      : (database
          .prepare(
            `SELECT canonical.submission_id, canonical.profile_id, canonical.admission_sequence,
       canonical.completed, admission.admission_sequence AS journal_sequence
     FROM conversation_submissions_v1 AS canonical INDEXED BY conversation_submissions_session_order_v1
     LEFT JOIN journal_submissions AS admission
       ON admission.runtime_id = canonical.runtime_id AND admission.history_id = canonical.history_id
       AND admission.session_id = canonical.session_id AND admission.client_id = canonical.client_id
       AND admission.submission_id = canonical.submission_id
     WHERE canonical.runtime_id = ? AND canonical.history_id = ? AND canonical.session_id = ?
       AND canonical.client_id = coalesce(?, canonical.client_id) AND (length(canonical.admission_sequence), canonical.admission_sequence) <= (?, ?)
       AND (? IS NULL OR (length(canonical.admission_sequence), canonical.admission_sequence) < (?, ?))
     ORDER BY length(canonical.admission_sequence) DESC, canonical.admission_sequence DESC LIMIT 33`,
          )
          .all(
            identity.runtimeId,
            identity.historyId,
            identity.sessionId,
            clientId,
            sequenceCut.length,
            sequenceCut,
            afterSequence,
            afterSequence?.length ?? 0,
            afterSequence ?? "0",
          ) as {
          submission_id: string;
          profile_id: string;
          admission_sequence: string;
          completed: number;
          journal_sequence: string | null;
        }[]);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const identifier = (value: unknown): value is string =>
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes("\0") &&
    decoder.decode(encoder.encode(value)) === value;
  const seen = new Set<string>();
  let previous: string | null = afterSequence;
  const admissions = rows.map((row) => {
    if (
      !identifier(row.submission_id) ||
      !identifier(row.profile_id) ||
      !validSequence(row.admission_sequence) ||
      row.admission_sequence === "0" ||
      row.journal_sequence !== row.admission_sequence ||
      (row.completed !== 0 && row.completed !== 1) ||
      seen.has(row.submission_id) ||
      BigInt(row.admission_sequence) > BigInt(sequenceCut) ||
      (previous !== null && BigInt(row.admission_sequence) >= BigInt(previous))
    )
      throw new Error("conversation admission metadata does not match its journal admission");
    previous = row.admission_sequence;
    seen.add(row.submission_id);
    return {
      submissionId: row.submission_id,
      profileId: row.profile_id,
      admissionSequence: row.admission_sequence,
      completion: row.completed === 1 ? "completed" : "incomplete",
    };
  });
  if (afterSequence !== null && admissions.length === 0)
    throw new Error("nonprogressing conversation admission page");
  return {
    identity,
    clientId,
    sequenceCut,
    afterSequence,
    admissions: admissions.slice(0, 32),
    more: admissions.length > 32,
  };
}

export function readConversationHistoryPage(
  database: Database,
  command: Extract<JournalCommand, { type: "conversation-history-page" }>,
): HistoryRead {
  const { identity, profileId, limit } = command;
  let { before } = command;
  if (!Number.isInteger(limit) || limit < 1 || limit > 8)
    throw new TypeError("invalid history limit");
  const present = database
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'conversation_records_v1'",
    )
    .get();
  let from = before ?? { sequence: String(BigInt(conversationSequence(database)) + 1n), end: null };
  if (!present) return { entries: [], before: null, from };
  if (command.beforeMessageId !== undefined) {
    const user = command.beforeMessageId.startsWith("user-");
    // INDEXED BY keeps the plan independent of statistics; v9 schema validation guarantees it.
    const row = database
      .prepare(
        `SELECT sequence FROM conversation_records_v1 INDEXED BY ${HISTORY_ANCHOR_INDEX}
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ?
         AND submission_id = ? AND kind = '${user ? "user-message" : "assistant-message"}'
       ORDER BY length(sequence), sequence LIMIT 1`,
      )
      .get(
        identity.runtimeId,
        identity.historyId,
        identity.sessionId,
        profileId,
        command.beforeMessageId.slice(user ? 5 : 10),
      ) as { sequence: string } | undefined;
    if (!row) throw new Error("history anchor unavailable");
    before = { sequence: row.sequence, end: null };
  }
  from = before ?? from;
  const rows = database
    .prepare(
      `SELECT records.sequence, records.kind, records.content_json, records.submission_id,
       canonical.admission_sequence, admission.admission_sequence AS journal_sequence
     FROM conversation_records_v1 AS records
     JOIN conversation_submissions_v1 AS canonical
       ON records.runtime_id = canonical.runtime_id AND records.history_id = canonical.history_id
       AND records.session_id = canonical.session_id AND records.client_id = canonical.client_id
       AND records.submission_id = canonical.submission_id AND records.profile_id = canonical.profile_id
     LEFT JOIN journal_submissions AS admission
       ON admission.runtime_id = canonical.runtime_id AND admission.history_id = canonical.history_id
       AND admission.session_id = canonical.session_id AND admission.client_id = canonical.client_id
       AND admission.submission_id = canonical.submission_id
     WHERE records.runtime_id = ? AND records.history_id = ? AND records.session_id = ?
       AND records.profile_id = ? AND records.kind IN ('user-message', 'assistant-message')
       ${before === null ? "" : `AND (printf('%03d', length(records.sequence)) || records.sequence) ${before.end === null ? "<" : "<="} ?`}
     ORDER BY (printf('%03d', length(records.sequence)) || records.sequence) DESC LIMIT ?`,
    )
    .all(
      identity.runtimeId,
      identity.historyId,
      identity.sessionId,
      profileId,
      ...(before === null
        ? []
        : [`${String(before.sequence.length).padStart(3, "0")}${before.sequence}`]),
      limit + 1,
    ) as {
    sequence: string;
    kind: "user-message" | "assistant-message";
    content_json: string;
    submission_id: string;
    admission_sequence: string;
    journal_sequence: string | null;
  }[];
  if (before?.end !== null && before !== null && rows[0]?.sequence !== before.sequence)
    throw new Error("history continuation unavailable");
  const entries: HistoryPart[] = [];
  let position: HistoryPosition | null = null;
  for (const row of rows) {
    if (entries.length === limit) break;
    if (
      !validSequence(row.sequence) ||
      row.sequence === "0" ||
      row.admission_sequence !== row.journal_sequence
    )
      throw new Error("history admission unavailable");
    const bytes = Buffer.from(decodeAssistantText(row.content_json), "utf8");
    let end = row.sequence === before?.sequence ? (before.end ?? bytes.length) : bytes.length;
    if (end > bytes.length || (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80))
      throw new Error("invalid history byte boundary");
    do {
      let start = Math.max(0, end - 4096);
      while (start > 0 && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
      const messageId = `${row.kind === "user-message" ? "user" : "assistant"}-${row.submission_id}`;
      entries.push({
        id: `history-${row.sequence}-${start}`,
        messageId,
        kind: row.kind === "user-message" ? "user" : "assistant",
        content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(start, end),
        ),
      });
      position = { sequence: row.sequence, end: start === 0 ? null : start };
      end = start;
    } while (end > 0 && entries.length < limit);
  }
  const oldestSequence = position?.sequence;
  const more =
    position !== null &&
    (position.end !== null ||
      (oldestSequence !== undefined &&
        rows.some((row) => BigInt(row.sequence) < BigInt(oldestSequence))));
  return { entries: entries.toReversed(), before: more ? position : null, from };
}

function readConversationTextPage(
  database: Database,
  command: Extract<JournalCommand, { type: "conversation-text-page" }>,
) {
  const { scope, afterSequence, offset } = command;
  assertConversationScope(scope);
  const admission = readAdmissionMetadata(database, scope);
  if (!admission || admission.completion === "unavailable") return undefined;
  const latest = conversationSequence(database);
  const sequenceCut = command.sequenceCut ?? latest;
  if (
    !validSequence(sequenceCut) ||
    !validSequence(afterSequence) ||
    BigInt(sequenceCut) > BigInt(latest) ||
    BigInt(afterSequence) > BigInt(sequenceCut) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 1_048_576 ||
    (afterSequence === "0" && offset !== 0)
  )
    throw new TypeError("invalid conversation text position");
  const rows = database
    .prepare(
      `SELECT sequence, kind, content_json FROM conversation_records_v1
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
       AND submission_id = ? AND profile_id = ? AND kind IN ('user-message', 'assistant-message')
       AND (length(sequence), sequence) <= (?, ?)
       AND (length(sequence), sequence) >= (?, ?) AND (? > 0 OR sequence <> ?)
     ORDER BY length(sequence), sequence LIMIT 9`,
    )
    .all(
      ...conversationScopeValues(scope),
      sequenceCut.length,
      sequenceCut,
      afterSequence.length,
      afterSequence,
      offset,
      afterSequence,
    ) as {
    sequence: string;
    kind: "user-message" | "assistant-message";
    content_json: string;
  }[];
  if (offset > 0 && rows[0]?.sequence !== afterSequence)
    throw new Error("conversation text continuation is missing");
  const messages: ConversationTextPart[] = [];
  let more = false;
  for (const row of rows) {
    if (messages.length === conversationTextLimits.partsPerPage) {
      more = true;
      break;
    }
    if (!validSequence(row.sequence) || row.sequence === "0")
      throw new Error("invalid conversation text sequence");
    const text = decodeAssistantText(row.content_json);
    const bytes = Buffer.from(text, "utf8");
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    if (decoder.decode(bytes) !== text)
      throw new Error("stored conversation text has invalid Unicode");
    let start = row.sequence === afterSequence ? offset : 0;
    if (start > 0) {
      const byte = bytes[start];
      if (byte === undefined || (byte & 0xc0) === 0x80)
        throw new Error("invalid conversation text byte offset");
    }
    do {
      let end = Math.min(start + conversationTextLimits.textBytesPerPart, bytes.length);
      while (end < bytes.length) {
        const byte = bytes[end];
        if (byte === undefined) throw new Error("invalid conversation text byte boundary");
        if ((byte & 0xc0) !== 0x80) break;
        end--;
      }
      const final = end === bytes.length;
      messages.push({
        sequence: row.sequence,
        kind: row.kind,
        offset: start,
        text: decoder.decode(bytes.subarray(start, end)),
        final,
      });
      start = end;
      if (messages.length === conversationTextLimits.partsPerPage) {
        if (!final) more = true;
        break;
      }
    } while (start < bytes.length);
    if (more) break;
  }
  return { scope, sequenceCut, afterSequence, offset, messages, more };
}

function readConversationMessageSearchPage(
  database: Database,
  command: Extract<JournalCommand, { type: "conversation-message-search-page" }>,
) {
  const { scope, query, afterSequence } = command;
  checkSessionDiscoveryScope(scope);
  if (!isConversationSearchQuery(query))
    throw new TypeError("conversation message search query is invalid");
  const latest = conversationSequence(database);
  const sequenceCut = command.sequenceCut ?? latest;
  if (
    !validSequence(sequenceCut) ||
    BigInt(sequenceCut) > BigInt(latest) ||
    (command.sequenceCut === null && afterSequence !== null) ||
    (afterSequence !== null &&
      (!validSequence(afterSequence) ||
        afterSequence === "0" ||
        BigInt(afterSequence) >= BigInt(sequenceCut)))
  )
    throw new TypeError("invalid conversation message search position");

  const invalidEvidence = database
    .prepare(
      `SELECT 1
       FROM conversation_records_v1 AS message
       LEFT JOIN conversation_submissions_v1 AS canonical
         ON canonical.runtime_id = message.runtime_id
         AND canonical.history_id = message.history_id
         AND canonical.session_id = message.session_id
         AND canonical.client_id = message.client_id
         AND canonical.submission_id = message.submission_id
       LEFT JOIN journal_submissions AS admission
         ON admission.runtime_id = message.runtime_id
         AND admission.history_id = message.history_id
         AND admission.session_id = message.session_id
         AND admission.client_id = message.client_id
         AND admission.submission_id = message.submission_id
       WHERE message.runtime_id = ? AND message.history_id = ? AND message.client_id = coalesce(?, message.client_id)
         AND message.kind IN ('user-message', 'assistant-message')
         AND (length(message.sequence) < length(?)
           OR (length(message.sequence) = length(?)
             AND message.sequence COLLATE BINARY <= ? COLLATE BINARY))
         AND (
           canonical.submission_id IS NULL OR admission.submission_id IS NULL
           OR message.profile_id IS NOT canonical.profile_id
           OR canonical.admission_sequence IS NOT admission.admission_sequence
           OR length(message.sequence) NOT BETWEEN 1 AND ${MAX_SEQUENCE_DIGITS}
           OR message.sequence GLOB '*[^0-9]*'
           OR substr(message.sequence, 1, 1) = '0'
           OR length(canonical.admission_sequence) NOT BETWEEN 1 AND ${MAX_SEQUENCE_DIGITS}
           OR canonical.admission_sequence GLOB '*[^0-9]*'
           OR substr(canonical.admission_sequence, 1, 1) = '0'
           OR length(admission.admission_sequence) NOT BETWEEN 1 AND ${MAX_SEQUENCE_DIGITS}
           OR admission.admission_sequence GLOB '*[^0-9]*'
           OR substr(admission.admission_sequence, 1, 1) = '0'
           OR length(message.session_id) NOT BETWEEN 1 AND 256
           OR instr(message.session_id, char(0)) > 0
           OR length(message.submission_id) NOT BETWEEN 1 AND 256
           OR instr(message.submission_id, char(0)) > 0
           OR length(message.profile_id) NOT BETWEEN 1 AND 256
           OR instr(message.profile_id, char(0)) > 0
           OR CASE WHEN json_valid(message.content_json) THEN
             json_type(message.content_json) IS NOT 'object'
             OR json_type(message.content_json, '$.text') IS NOT 'text'
             OR (SELECT count(*) FROM json_each(message.content_json)) <> 1
           ELSE 1 END
         )
       LIMIT 1`,
    )
    .get(scope.runtimeId, scope.historyId, scope.clientId, sequenceCut, sequenceCut, sequenceCut);
  if (invalidEvidence !== undefined)
    throw new Error("saved conversation message search evidence is invalid");

  const rows = database
    .prepare(
      `WITH search_term(search_text) AS (VALUES (?))
       SELECT message.session_id, message.submission_id, canonical.profile_id,
         canonical.admission_sequence, message.sequence AS message_sequence,
         message.kind, message.content_json
       FROM conversation_records_v1 AS message
       JOIN conversation_submissions_v1 AS canonical
         ON canonical.runtime_id = message.runtime_id
         AND canonical.history_id = message.history_id
         AND canonical.session_id = message.session_id
         AND canonical.client_id = message.client_id
         AND canonical.submission_id = message.submission_id
         AND canonical.profile_id = message.profile_id
       JOIN journal_submissions AS admission
         ON admission.runtime_id = message.runtime_id
         AND admission.history_id = message.history_id
         AND admission.session_id = message.session_id
         AND admission.client_id = message.client_id
         AND admission.submission_id = message.submission_id
         AND admission.admission_sequence = canonical.admission_sequence
       CROSS JOIN search_term
       WHERE message.runtime_id = ? AND message.history_id = ? AND message.client_id = coalesce(?, message.client_id)
         AND message.kind IN ('user-message', 'assistant-message')
         AND (length(message.sequence) < length(?)
           OR (length(message.sequence) = length(?)
             AND message.sequence COLLATE BINARY <= ? COLLATE BINARY))
         AND (? IS NULL OR length(message.sequence) < length(?)
           OR (length(message.sequence) = length(?)
             AND message.sequence COLLATE BINARY < ? COLLATE BINARY))
         AND instr(CAST(json_extract(message.content_json, '$.text') AS BLOB),
           CAST(search_term.search_text AS BLOB)) > 0
       ORDER BY length(message.sequence) DESC, message.sequence COLLATE BINARY DESC
       LIMIT 9`,
    )
    .all(
      query,
      scope.runtimeId,
      scope.historyId,
      scope.clientId,
      sequenceCut,
      sequenceCut,
      sequenceCut,
      afterSequence,
      afterSequence,
      afterSequence,
      afterSequence,
    ) as unknown as RawConversationSearchMessage[];
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const hits = rows.map((row) => {
    let text: string;
    try {
      text = decodeAssistantText(row.content_json);
    } catch {
      throw new Error("saved conversation message search evidence is invalid");
    }
    if (
      decoder.decode(encoder.encode(text)) !== text ||
      !validSessionId(row.session_id) ||
      !validSessionId(row.submission_id) ||
      !validSessionId(row.profile_id) ||
      !validSequence(row.admission_sequence) ||
      row.admission_sequence === "0" ||
      !validSequence(row.message_sequence) ||
      row.message_sequence === "0" ||
      (row.kind !== "user-message" && row.kind !== "assistant-message") ||
      !text.includes(query)
    )
      throw new Error("saved conversation message search evidence is invalid");
    const matchOffset = text.indexOf(query);
    const queryLength = Array.from(query).length;
    const matchPosition = Array.from(text.slice(0, matchOffset)).length;
    const excerptStart = Math.max(
      0,
      matchPosition - Math.floor((240 - Math.min(queryLength, 240)) / 2),
    );
    let excerpt = "";
    let position = 0;
    let excerptLength = 0;
    let omittedSuffix = false;
    for (const codePoint of text) {
      if (position++ < excerptStart) continue;
      if (excerptLength === 240) {
        omittedSuffix = true;
        break;
      }
      excerpt += codePoint;
      excerptLength++;
    }
    return {
      sessionId: row.session_id,
      submissionId: row.submission_id,
      profileId: row.profile_id,
      admissionSequence: row.admission_sequence,
      messageSequence: row.message_sequence,
      kind: row.kind,
      excerpt,
      excerptTruncated: excerptStart > 0 || omittedSuffix,
    };
  });
  return { scope, query, sequenceCut, afterSequence, hits };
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

function isNoEffectPermissionRefusal(contentJson: string): boolean {
  let content: unknown;
  try {
    content = JSON.parse(contentJson) as unknown;
  } catch {
    return false;
  }
  if (content === null || typeof content !== "object" || Array.isArray(content)) return false;
  const result = content as Record<string, unknown>;
  return (
    Object.keys(result).length === 2 &&
    Object.hasOwn(result, "status") &&
    Object.hasOwn(result, "reason") &&
    result["status"] === "denied" &&
    (result["reason"] === "policy" ||
      result["reason"] === "revoked" ||
      result["reason"] === "stopped")
  );
}

function appendConversationRecord(
  database: Database,
  write: ConversationWrite,
): StoredConversationRecord {
  return transaction(database, () => {
    assertConversationScope(write.scope);
    if (
      typeof write.recordId !== "string" ||
      write.recordId.length === 0 ||
      write.recordId.length > 256 ||
      write.recordId.includes("\0")
    ) {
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
      (write.providerId !== null &&
        (write.providerId.length === 0 ||
          write.providerId.length > 256 ||
          write.providerId.includes("\0"))) ||
      (write.accountBindingId !== null &&
        (write.accountBindingId.length === 0 ||
          write.accountBindingId.length > 256 ||
          write.accountBindingId.includes("\0"))) ||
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
      } else if (!isNoEffectPermissionRefusal(write.contentJson)) {
        conflict("tool result without a journal receipt must be a no-effect permission refusal");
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
    if (write.opaqueJson !== null && write.providerId === null) {
      throw new TypeError("opaque provider history requires provider/account provenance");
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
// other unresolved effect still blocks completion.
function completeConversationSubmission(
  database: Database,
  scope: ConversationScope,
  interruptedEffectId?: string,
): ConversationCompletion {
  return transaction(database, () => {
    const submission = conversationSubmission(database, scope);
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
    if (unresolvedEffect) conflict("conversation submission has an effect with unknown outcome");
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

function assertNoUnknownConversationEffect(database: Database, scope: ConversationScope): void {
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

function readConversationCut(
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
    const latestCheckpoint = readLatestCompaction(database, request.scope);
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
      JSON.stringify(replacedSequences),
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
        ...(checkpoint === undefined ? {} : { checkpoint }),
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
      .run(compactionProjectionKey(request.scope, request.requestId), checkpoint?.plan.id ?? null);
    const cut = readConversationCut(database, request.scope, request.requestId);
    if (!cut) throw new Error("conversation request cut insert failed");
    return cut;
  });
}

function createConversationSchema(database: Database): void {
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

function isExactSchema(
  objects: readonly { readonly name: string }[],
  names: readonly string[],
): boolean {
  const actual = objects.map(({ name }) => name).toSorted();
  const expected = [...names].toSorted();
  return (
    actual.length === expected.length && actual.every((name, index) => name === expected[index])
  );
}

function validateConversationSchema(database: Database): void {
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
  const lastRecord = database
    .prepare(
      "SELECT sequence FROM conversation_records_v1 ORDER BY length(sequence) DESC, sequence DESC LIMIT 1",
    )
    .get() as { readonly sequence: string } | undefined;
  if ((lastRecord?.sequence ?? "0") !== sequence) {
    throw new Error("conversation sequence metadata does not match its records");
  }
}

/**
 * Two runtimes opening one fresh home both see an empty schema and race to create it; the loser fails
 * with "already exists" or a lock timeout. Reopening sees the winner's finished schema, so retry those.
 */
async function openDatabase(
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
    const objects = database
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view', 'trigger', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { readonly name: string }[];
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
    const dispatchSchema = isExactSchema(objects, [
      ...historySchemaObjects,
      QUEUE_DISPATCH_INDEX,
      EFFECT_DISPATCH_INDEX,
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
        !dispatchSchema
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
        (schemaVersion === 10) !== dispatchSchema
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
      if ((lastEvent?.sequence ?? "0") !== lastSequence) {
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

function errorValue(error: unknown): { readonly name: string; readonly message: string } {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

async function startWorker(databasePath: string): Promise<void> {
  const port = parentPort;
  if (!port) return;
  silenceSqliteExperimentalWarning();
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
          case "child-store":
            value = transaction(database, () => applyChildStoreCommand(database, message.command));
            break;
          case "compaction":
            value = transaction(database, () => applyCompactionCommand(database, message.command));
            break;
          case "grant-store":
            value = transaction(database, () => applyGrantCommand(database, message.command));
            break;
          case "session-catalog-page":
            value = transaction(database, () =>
              querySessionCatalog(
                database,
                message.scope,
                message.query,
                sessionCatalogCohort(
                  database,
                  message.scope,
                  message.position?.sequenceCut ?? null,
                ),
                message.position,
              ),
            );
            break;
          case "session-metadata-read":
            value = transaction(database, () =>
              getSessionMetadata(database, message.scope, message.identity),
            );
            break;
          case "session-metadata-update":
            value = transaction(database, () =>
              updateSessionMetadata(
                database,
                message.scope,
                message.identity,
                message.expectedRevision,
                message.values,
              ),
            );
            break;
          case "session-filter-page":
            value = pageFilteredSessions(
              database,
              message.scope,
              message.filter,
              message.sequenceCut,
              message.afterSessionId,
            );
            break;
          case "admit":
            value = submit(database, message.scope, message.payloadDigest, message.enqueue);
            break;
          case "queue-read":
            value = readQueue(database, message.scope);
            break;
          case "queue-page": {
            const rows = database
              .prepare(`
              SELECT runtime_id, history_id, session_id, client_id, submission_id
              FROM journal_submissions JOIN journal_queue_v3 USING(admission_sequence)
              WHERE runtime_id = ? AND history_id = ?
                AND (length(admission_sequence) > length(?) OR
                  (length(admission_sequence) = length(?) AND admission_sequence > ?))
              ORDER BY length(admission_sequence), admission_sequence LIMIT 65
            `)
              .all(
                message.runtimeId,
                message.historyId,
                message.afterSequence,
                message.afterSequence,
                message.afterSequence,
              ) as {
              runtime_id: string;
              history_id: string;
              session_id: string;
              client_id: string;
              submission_id: string;
            }[];
            const receipts = rows.slice(0, 64).map((row) => {
              const receipt = readQueue(database, {
                identity: {
                  runtimeId: row.runtime_id,
                  historyId: row.history_id,
                  sessionId: row.session_id,
                },
                clientId: row.client_id,
                submissionId: row.submission_id,
              });
              if (!receipt) throw new Error("queue admission disappeared during enumeration");
              return receipt;
            });
            value = {
              receipts,
              nextSequence: rows.length > 64 ? receipts.at(-1)?.admissionSequence : undefined,
            };
            break;
          }
          case "queue-transition":
            value = transitionQueue(
              database,
              message.scope,
              message.expectedVersion,
              message.state,
              message.revalidated,
            );
            break;
          case "approval-read": {
            const admission = findSubmission(database, message.scope);
            if (!admission) {
              value = [];
              break;
            }
            const rows = database
              .prepare(
                "SELECT approval_id, target_digest, decision, sequence FROM journal_approvals_v3 WHERE admission_sequence = ? ORDER BY length(sequence), sequence",
              )
              .all(admission.admission_sequence) as {
              approval_id: string;
              target_digest: string;
              decision: JournalApprovalReceipt["decision"];
              sequence: string;
            }[];
            value = rows.map(
              (row): JournalApprovalReceipt => ({
                scope: message.scope,
                admissionSequence: admission.admission_sequence,
                approvalId: row.approval_id,
                targetDigest: row.target_digest,
                decision: row.decision,
                sequence: row.sequence,
              }),
            );
            break;
          }
          case "approval-decision":
            value = decideApproval(database, message);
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
          case "latest-admission":
            value = readLatestAdmission(database, message.identity, message.clientId);
            break;
          case "admission-metadata":
            value = readAdmissionMetadata(database, message.scope);
            break;
          case "read":
            value = readSubmission(database, message.scope);
            break;
          case "user-read": {
            const rows = database
              .prepare(`SELECT client_id FROM journal_submissions
              WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND submission_id = ? LIMIT 2`)
              .all(
                message.identity.runtimeId,
                message.identity.historyId,
                message.identity.sessionId,
                message.submissionId,
              ) as { client_id: string }[];
            const row = rows[0];
            // Public saved-record keys omit the client instance: refuse ambiguous keys.
            value =
              rows.length === 1 && row
                ? readSubmission(database, {
                    identity: message.identity,
                    clientId: row.client_id,
                    submissionId: message.submissionId,
                  })
                : undefined;
            break;
          }
          case "discover-sessions":
            value = discoverSessions(database, message.scope);
            break;
          case "discover-sessions-page":
            value = pageSessions(
              database,
              message.scope,
              message.sequenceCut,
              message.afterSessionId,
            );
            break;
          case "discover":
            value = discoverSubmissions(database, message.identity, message.clientId);
            break;
          case "journal-submission-page":
            value = pageSubmissions(
              database,
              message.identity,
              message.clientId,
              message.sequenceCut,
              message.afterSequence,
            );
            break;
          case "conversation-append":
            value = appendConversationRecord(database, message.write);
            break;
          case "conversation-complete":
            value = completeConversationSubmission(
              database,
              message.scope,
              message.interruptedEffectId,
            );
            break;
          case "conversation-capture-cut":
            value = captureConversationCut(database, message.request);
            break;
          case "conversation-read-assistant-text":
            value = readLatestAssistantText(database, message.scope);
            break;
          case "conversation-read-segments":
            value = readConversationSegments(database, message.scope);
            break;
          case "conversation-text-page":
            value = readConversationTextPage(database, message);
            break;
          case "conversation-fork":
            value = transaction(database, () => forkConversation(database, message.input));
            break;
          case "conversation-fork-links":
            value = readForkLinks(database);
            break;
          case "conversation-handoff-link":
            transaction(database, () => linkHandoff(database, message.input));
            value = null;
            break;
          case "conversation-history-page":
            value = readConversationHistoryPage(database, message);
            break;
          case "conversation-message-search-page":
            value = readConversationMessageSearchPage(database, message);
            break;
          case "conversation-admissions-page":
            value = readConversationAdmissionsPage(database, message);
            break;
          case "conversation-read-cut":
            value = readConversationCut(database, message.scope, message.requestId);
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
