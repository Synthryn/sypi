import { type SessionCatalogCohort } from "../session-catalog.ts";
import type { EventHistoryIdentity } from "../../../../protocol/src/event-contract.ts";
import {
  filterIdentifier,
  prepareSessionFilter,
  type SessionFilter,
} from "../session-filter-pages.ts";
import {
  MAX_SEQUENCE_DIGITS,
  SUBMISSION_RECOVERY_SQL,
  sequenceValue,
  validSequence,
  validSessionId,
} from "./events.ts";
import {
  MAX_JOURNAL_DISCOVERY_RESULTS,
  type Database,
  type JournalDiscoveryBatch,
  type JournalSessionDiscoveryBatch,
  type JournalSessionDiscoveryScope,
  type JournalSessionPageRead,
  type JournalSubmissionPageRead,
  type RawDiscoverySubmission,
  type RecoveryState,
} from "./types.ts";

export function discoverSessions(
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

export function checkSessionDiscoveryScope(scope: JournalSessionDiscoveryScope): void {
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

export function pageSessions(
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

export function sessionCatalogCohort(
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

export function pageFilteredSessions(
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

export function discoverSubmissions(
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

export function pageSubmissions(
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
