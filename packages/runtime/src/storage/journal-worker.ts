import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { silenceSqliteExperimentalWarning } from "../sqlite-warning.ts";
import {
  getSessionMetadata,
  querySessionCatalog,
  updateSessionMetadata,
} from "./session-catalog.ts";
import { applyChildStoreCommand } from "./child-work.ts";
import { applyCompactionCommand } from "./compaction.ts";
import { applyGrantCommand } from "../permissions/grants.ts";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { forkConversation, linkHandoff, readForkLinks } from "./conversation-fork.ts";
import { dropContext, readContextBlocks, stampProviderRequest } from "./session-context.ts";
import { removeSessionFiles } from "./session-files.ts";
import { purgeSession, privateSessions } from "./session-purge.ts";
import { setAsideHolding } from "./journal/recovery.ts";
import { repairBackupPath } from "./journal/repair-backup.ts";
import type { SessionDeleteResult } from "../../../protocol/src/session-catalog.ts";
import { findExisting, importConversation, readPackSource } from "./session-pack.ts";
import { sqliteSessionSource } from "./session-search.ts";
import {
  latestSessionOf,
  clientWorkedIn,
  privateSessionsIn,
  readSessionHome,
  readSessionState,
  recordSessionHome,
  writeSessionState,
} from "./session-home.ts";
import {
  type Database,
  type JournalApprovalReceipt,
  type JournalBuild,
  type JournalMessage,
} from "./journal/types.ts";
import { findSubmission, sequenceValue, transaction } from "./journal/events.ts";
import { isJournalRequest } from "./journal/validators.ts";
import {
  readAdmissionMetadata,
  readLatestAdmission,
  readSubmission,
  recordIntent,
  recordResult,
  submit,
} from "./journal/submissions.ts";
import {
  discoverSessions,
  discoverSubmissions,
  pageFilteredSessions,
  pageSessions,
  pageSubmissions,
  sessionCatalogCohort,
} from "./journal/discovery.ts";
import { decideApproval, readQueue, transitionQueue } from "./journal/queue.ts";
import {
  appendConversationRecord,
  completeConversationSubmission,
  readConversationSegments,
  readLatestAssistantText,
} from "./journal/conversation-records.ts";
import {
  readConversationAdmissionsPage,
  readConversationHistoryPage,
  readConversationMessageSearchPage,
  readConversationTextPage,
} from "./journal/conversation-history.ts";
import { captureConversationCut, readConversationCut } from "./journal/conversation-cut.ts";
import { openDatabase } from "./journal/open.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";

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
    port.on("message", (message: unknown) => {
      if (!isJournalRequest(message)) {
        const id = isRecord(message) ? message["id"] : undefined;
        const error = errorValue(new TypeError("journal worker received a malformed request"));
        send(
          typeof id === "number"
            ? ({ kind: "response", id, error } satisfies JournalMessage)
            : ({ kind: "fatal", error } satisfies JournalMessage),
        );
        return;
      }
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
                message.folder,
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
            value = rows.map((row): JournalApprovalReceipt => ({
              scope: message.scope,
              admissionSequence: admission.admission_sequence,
              approvalId: row.approval_id,
              targetDigest: row.target_digest,
              decision: row.decision,
              sequence: row.sequence,
            }));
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
              message.acceptUnknown === true,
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
          case "session-pack-read":
            value = readPackSource(database, message.identity, message.profileId);
            break;
          case "session-pack-existing":
            value = findExisting(database, message.identity, message.sourceSessionId);
            break;
          case "session-pack-import":
            value = transaction(database, () => importConversation(database, message.input));
            break;
          case "session-home-record":
            transaction(database, () =>
              recordSessionHome(database, message.identity, message.homeProfileId),
            );
            value = null;
            break;
          case "session-home-read":
            value = readSessionHome(database, message.identity) ?? null;
            break;
          case "session-state-read":
            value = readSessionState(database, message.identity) ?? null;
            break;
          case "session-state-write":
            transaction(database, () =>
              writeSessionState(
                database,
                message.identity,
                message.homeProfileId,
                message.stateJson,
              ),
            );
            value = null;
            break;
          case "session-home-latest":
            value =
              latestSessionOf(database, message.scope, message.profileId, message.folder) ?? null;
            break;
          case "session-home-private":
            value = privateSessionsIn(database, message.scope, message.folder);
            break;
          case "session-private-all":
            value = privateSessions(database, message.scope);
            break;
          case "session-home-client":
            value = clientWorkedIn(database, message.scope, message.clientId, message.directory);
            break;
          case "session-search-sessions":
            value = sqliteSessionSource(database, message.scope, message.profileId).sessions(
              message.limit,
            );
            break;
          case "session-search-records":
            value = sqliteSessionSource(database, message.scope, message.profileId).records(
              message.sessionId,
              message.limit,
            );
            break;
          case "session-delete": {
            const erased: EventHistoryIdentity[] = [];
            value = transaction(database, () => purgeSession(database, message.identity, erased));
            removeSessionFiles(dirname(databasePath), erased);
            if ((value as SessionDeleteResult).status === "deleted") {
              // The copy from before the first repair and the write-ahead log still hold it.
              rmSync(repairBackupPath(databasePath), { force: true });
              database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
              // A set-aside journal may be the only copy of other sessions, so it is named, not erased.
              const setAside = setAsideHolding(databasePath, message.identity.sessionId);
              // Plugins keep state by session, so the helpers' ids go back with the answer.
              const helpers = erased
                .filter((owned) => owned.historyId === message.identity.historyId)
                .map((owned) => owned.sessionId)
                .filter((id) => id !== message.identity.sessionId);
              value = {
                status: "deleted",
                ...(setAside.length > 0 && { setAside }),
                ...(helpers.length > 0 && { helpers }),
              };
            }
            break;
          }
          case "context-blocks":
            value = readContextBlocks(database, message.identity);
            break;
          case "context-drop":
            value = transaction(database, () =>
              dropContext(database, message.identity, message.turnId),
            );
            break;
          case "context-stamp-request":
            value =
              transaction(database, () =>
                stampProviderRequest(database, message.identity, message.nowMs),
              ) ?? null;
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
