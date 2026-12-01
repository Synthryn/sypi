import {
  type Database,
  type JournalApprovalReceipt,
  type JournalCommand,
  type JournalQueueReceipt,
  type JournalQueueState,
  type JournalScope,
} from "./types.ts";
import { conflict, nextSequence, transaction } from "./events.ts";
import { storedEnqueue } from "./validators.ts";
import { findSubmission } from "./submissions.ts";

export function readQueue(
  database: Database,
  scope: JournalScope,
): JournalQueueReceipt | undefined {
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
    enqueue: storedEnqueue(row.enqueue_json),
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

export function transitionQueue(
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

export function suspendQueuedAdmissions(database: Database): void {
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

export function decideApproval(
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
