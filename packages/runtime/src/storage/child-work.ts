import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  isChildWorkSnapshot,
  type ChildHandoffReceipt,
  type ChildWorkSnapshot,
} from "../../../protocol/src/child-work-contract.ts";

/** A stored snapshot, refused loudly when the column no longer holds a well-formed one. */
export function storedChildSnapshot(json: string): ChildWorkSnapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("child record is corrupt: snapshot_json is not valid JSON");
  }
  if (!isChildWorkSnapshot(parsed))
    throw new Error("child record is corrupt: snapshot_json is not a child work snapshot");
  return parsed;
}

export interface ChildAdmissionRecord {
  readonly key: string;
  readonly fingerprint: string;
  readonly snapshot: ChildWorkSnapshot;
  /**
   * A later attempt of an already recorded child on another model (a fallback): a fresh
   * admission and submission of the same child, never a second child record.
   */
  readonly retry?: true;
}
export interface ChildWorkStore {
  read(parentRunId: string): Promise<readonly ChildWorkSnapshot[]>;
  readSession(identity: EventHistoryIdentity): Promise<readonly ChildWorkSnapshot[]>;
  update(snapshot: ChildWorkSnapshot, expectedVersion: string): Promise<ChildWorkSnapshot>;
  handoff(receipt: ChildHandoffReceipt): Promise<ChildHandoffReceipt>;
}
export type ChildStoreCommand =
  | { readonly kind: "read"; readonly parentRunId: string }
  | { readonly kind: "read-session"; readonly identity: EventHistoryIdentity }
  | { readonly kind: "handoff"; readonly receipt: ChildHandoffReceipt }
  | {
      readonly kind: "update";
      readonly snapshot: ChildWorkSnapshot;
      readonly expectedVersion: string;
    };
export const CHILD_SCHEMA_OBJECTS = ["journal_children_v7"] as const;
export function createChildSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE journal_children_v7 (
      run_id TEXT PRIMARY KEY, parent_run_id TEXT NOT NULL, delegation_key TEXT NOT NULL,
      fingerprint TEXT NOT NULL, snapshot_json TEXT NOT NULL,
      UNIQUE(parent_run_id, delegation_key)
    ) STRICT;
  `);
}
export function insertChildAdmission(database: DatabaseSync, record: ChildAdmissionRecord): void {
  if (record.retry) return;
  const previous = database
    .prepare(
      "SELECT fingerprint FROM journal_children_v7 WHERE parent_run_id = ? AND delegation_key = ?",
    )
    .get(record.snapshot.parent.execution.runId, record.key) as { fingerprint: string } | undefined;
  if (previous)
    throw new Error(
      previous.fingerprint === record.fingerprint
        ? "child admission already recorded"
        : "child delegation key conflicts",
    );
  database
    .prepare("INSERT INTO journal_children_v7 VALUES (?, ?, ?, ?, ?)")
    .run(
      record.snapshot.child.execution.runId,
      record.snapshot.parent.execution.runId,
      record.key,
      record.fingerprint,
      JSON.stringify(record.snapshot),
    );
}
export function recoverChildren(database: DatabaseSync): void {
  const rows = database.prepare("SELECT run_id, snapshot_json FROM journal_children_v7").all() as {
    run_id: string;
    snapshot_json: string;
  }[];
  for (const row of rows) {
    const snapshot = storedChildSnapshot(row.snapshot_json);
    if (snapshot.lifecycle === "terminal") continue;
    const recovered: ChildWorkSnapshot = {
      ...snapshot,
      version: String(BigInt(snapshot.version) + 1n),
      lifecycle: "terminal",
      outcome: snapshot.lifecycle === "queued" ? "interrupted" : "unknown",
      retirement: snapshot.lifecycle === "queued" ? "quiescent" : "unknown",
    };
    database
      .prepare("UPDATE journal_children_v7 SET snapshot_json = ? WHERE run_id = ?")
      .run(JSON.stringify(recovered), row.run_id);
  }
}
export function applyChildStoreCommand(
  database: DatabaseSync,
  command: ChildStoreCommand,
): readonly ChildWorkSnapshot[] | ChildWorkSnapshot | ChildHandoffReceipt {
  if (command.kind === "read-session") {
    const { runtimeId, historyId, sessionId } = command.identity;
    const rows = database
      .prepare(
        `SELECT snapshot_json FROM journal_children_v7
       WHERE json_extract(snapshot_json, '$.parent.identity.runtimeId') = ?
         AND json_extract(snapshot_json, '$.parent.identity.historyId') = ?
         AND json_extract(snapshot_json, '$.parent.identity.sessionId') = ?
       ORDER BY rowid`,
      )
      .all(runtimeId, historyId, sessionId) as { snapshot_json: string }[];
    return rows.map((row) => storedChildSnapshot(row.snapshot_json));
  }
  if (command.kind === "read") {
    const rows = database
      .prepare(
        "SELECT snapshot_json FROM journal_children_v7 WHERE parent_run_id = ? ORDER BY rowid",
      )
      .all(command.parentRunId) as { snapshot_json: string }[];
    return rows.map((row) => storedChildSnapshot(row.snapshot_json));
  }
  if (command.kind === "handoff") {
    const receipt = command.receipt;
    const row = database
      .prepare(
        "SELECT snapshot_json FROM journal_children_v7 WHERE run_id = ? AND parent_run_id = ?",
      )
      .get(receipt.childRunId, receipt.parentRunId) as { snapshot_json: string } | undefined;
    if (!row) throw new Error("child record is unavailable");
    const snapshot = storedChildSnapshot(row.snapshot_json);
    const previous = snapshot.handoffs?.find((item) => item.key === receipt.key);
    if (previous) {
      if (
        previous.resultRevision !== receipt.resultRevision ||
        previous.previousContextRevision !== receipt.previousContextRevision ||
        previous.summary !== receipt.summary
      )
        throw new Error("child handoff key conflicts");
      return previous;
    }
    if (
      snapshot.lifecycle !== "terminal" ||
      snapshot.retirement !== "quiescent" ||
      snapshot.result?.revision !== receipt.resultRevision ||
      (snapshot.handoffs?.length ?? 0) >= 16
    )
      throw new Error("child handoff result is unavailable");
    const highWater = database
      .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
      .get() as { value: string };
    const recorded = { ...receipt, sequence: String(BigInt(highWater.value) + 1n) };
    database
      .prepare("UPDATE conversation_meta_v1 SET value = ? WHERE key = 'last_sequence'")
      .run(recorded.sequence);
    database
      .prepare("UPDATE journal_children_v7 SET snapshot_json = ? WHERE run_id = ?")
      .run(
        JSON.stringify({ ...snapshot, handoffs: [...(snapshot.handoffs ?? []), recorded] }),
        receipt.childRunId,
      );
    return recorded;
  }
  const row = database
    .prepare("SELECT snapshot_json FROM journal_children_v7 WHERE run_id = ?")
    .get(command.snapshot.child.execution.runId) as { snapshot_json: string } | undefined;
  if (!row) throw new Error("child record is unavailable");
  const previous = storedChildSnapshot(row.snapshot_json);
  if (
    previous.version !== command.expectedVersion ||
    previous.lifecycle === "terminal" ||
    JSON.stringify(previous.child) !== JSON.stringify(command.snapshot.child) ||
    JSON.stringify(previous.parent) !== JSON.stringify(command.snapshot.parent) ||
    JSON.stringify(previous.role) !== JSON.stringify(command.snapshot.role) ||
    BigInt(command.snapshot.version) !== BigInt(previous.version) + 1n
  )
    throw new Error("child record revision conflict");
  database
    .prepare("UPDATE journal_children_v7 SET snapshot_json = ? WHERE run_id = ?")
    .run(JSON.stringify(command.snapshot), command.snapshot.child.execution.runId);
  return command.snapshot;
}
