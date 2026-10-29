import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { prepareConversationScope, type ConversationScope } from "./conversation.ts";

export interface CompactionPlan {
  readonly id: string;
  readonly scope: ConversationScope;
  readonly requestId: string;
  readonly sourceSequence: string;
  readonly parentId: string | null;
  readonly method: "summary" | "truncate";
  readonly boundary: "next-request" | "next-run";
  readonly providerId: string;
  readonly accountBindingId: string;
  readonly model: string;
  readonly configRevision: string;
  readonly sourceSequences: readonly string[];
  readonly retainedSequences: readonly string[];
  readonly originalReferences: readonly string[];
  readonly promptDigest: string;
}
export interface CompactionCheckpoint {
  readonly plan: CompactionPlan;
  readonly text: string;
  readonly digest: string;
  readonly summaryEffectId: string | null;
}
export interface CompactionAttempt {
  readonly plan: CompactionPlan;
  readonly status:
    | "proposed"
    | "approved"
    | "declined"
    | "preparing"
    | "cancelled"
    | "failed"
    | "stale"
    | "no-progress"
    | "committed";
  readonly reason: string;
}
export type CompactionCommand =
  | { readonly kind: "attempt"; readonly attempt: CompactionAttempt }
  | { readonly kind: "commit"; readonly checkpoint: CompactionCheckpoint }
  | { readonly kind: "latest"; readonly scope: ConversationScope }
  | { readonly kind: "read"; readonly id: string; readonly scope: ConversationScope }
  | { readonly kind: "attempts"; readonly scope: ConversationScope; readonly requestId: string };
export interface CompactionStore {
  appendAttempt(attempt: CompactionAttempt): Promise<void>;
  commit(checkpoint: CompactionCheckpoint): Promise<CompactionCheckpoint>;
  latest(scope: ConversationScope): Promise<CompactionCheckpoint | undefined>;
  read(scope: ConversationScope, id: string): Promise<CompactionCheckpoint | undefined>;
  attempts(scope: ConversationScope, requestId: string): Promise<readonly CompactionAttempt[]>;
}
export const COMPACTION_SCHEMA_OBJECTS = [
  "context_attempts_v6",
  "context_checkpoints_v6",
  "context_attempts_scope_v6",
  "context_checkpoints_scope_v6",
  "context_projections_v6",
] as const;
export function createCompactionSchema(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE context_attempts_v6 (
      sequence INTEGER PRIMARY KEY, runtime_id TEXT NOT NULL, history_id TEXT NOT NULL,
      session_id TEXT NOT NULL, profile_id TEXT NOT NULL, submission_id TEXT NOT NULL,
      request_id TEXT NOT NULL, plan_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
      UNIQUE(plan_id, status)
    ) STRICT;
    CREATE INDEX context_attempts_scope_v6 ON context_attempts_v6(runtime_id, history_id, session_id, profile_id, submission_id, request_id);
    CREATE TABLE context_checkpoints_v6 (
      sequence INTEGER PRIMARY KEY, runtime_id TEXT NOT NULL, history_id TEXT NOT NULL,
      session_id TEXT NOT NULL, profile_id TEXT NOT NULL, plan_id TEXT NOT NULL UNIQUE,
      parent_id TEXT, payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX context_checkpoints_scope_v6 ON context_checkpoints_v6(runtime_id, history_id, session_id, profile_id, sequence DESC);
    CREATE TABLE context_projections_v6 (
      projection_key TEXT PRIMARY KEY, checkpoint_id TEXT,
      FOREIGN KEY(checkpoint_id) REFERENCES context_checkpoints_v6(plan_id)
    ) STRICT;
  `);
}
function scopeValues(scope: ConversationScope): string[] {
  prepareConversationScope(scope);
  return [
    scope.identity.runtimeId,
    scope.identity.historyId,
    scope.identity.sessionId,
    scope.profileId,
  ];
}
export function compactionDigest(text: string): string {
  return `sha256:${createHash("sha256").update(text).digest("hex")}`;
}
function identifier(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0")
  );
}
function checkPlan(plan: CompactionPlan): void {
  scopeValues(plan.scope);
  if (
    ![
      plan.id,
      plan.requestId,
      plan.providerId,
      plan.accountBindingId,
      plan.model,
      plan.configRevision,
    ].every(identifier) ||
    !/^[1-9][0-9]{0,127}$/u.test(plan.sourceSequence) ||
    (plan.parentId !== null && !identifier(plan.parentId)) ||
    !["summary", "truncate"].includes(plan.method) ||
    !["next-request", "next-run"].includes(plan.boundary) ||
    ![plan.sourceSequences, plan.retainedSequences, plan.originalReferences].every(
      (items) => Array.isArray(items) && items.length <= 1024 && items.every(identifier),
    ) ||
    new Set([...plan.sourceSequences, ...plan.retainedSequences]).size !==
      plan.sourceSequences.length + plan.retainedSequences.length ||
    !/^sha256:[a-f0-9]{64}$/u.test(plan.promptDigest) ||
    Buffer.byteLength(JSON.stringify(plan)) > 65_536
  )
    throw new TypeError("invalid compaction plan");
}
function decodeCheckpoint(payload: string): CompactionCheckpoint {
  const checkpoint = JSON.parse(payload) as CompactionCheckpoint;
  checkPlan(checkpoint.plan);
  if (
    typeof checkpoint.text !== "string" ||
    checkpoint.text.trim().length === 0 ||
    Buffer.byteLength(checkpoint.text) > 65_536 ||
    checkpoint.digest !== compactionDigest(checkpoint.text) ||
    (checkpoint.summaryEffectId !== null && !identifier(checkpoint.summaryEffectId))
  )
    throw new Error("invalid compaction checkpoint");
  return checkpoint;
}
export function readLatestCompaction(
  database: DatabaseSync,
  scope: ConversationScope,
): CompactionCheckpoint | undefined {
  const row = database
    .prepare(
      `SELECT payload FROM context_checkpoints_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? ORDER BY sequence DESC LIMIT 1`,
    )
    .get(...scopeValues(scope)) as { payload: string } | undefined;
  return row ? decodeCheckpoint(row.payload) : undefined;
}
export function applyCompactionCommand(
  database: DatabaseSync,
  command: CompactionCommand,
): unknown {
  if (command.kind === "latest") return readLatestCompaction(database, command.scope);
  if (command.kind === "read") {
    if (!identifier(command.id)) throw new TypeError("invalid checkpoint id");
    const row = database
      .prepare(
        `SELECT payload FROM context_checkpoints_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? AND plan_id = ?`,
      )
      .get(...scopeValues(command.scope), command.id) as { payload: string } | undefined;
    return row ? decodeCheckpoint(row.payload) : undefined;
  }
  if (command.kind === "attempts") {
    if (!identifier(command.requestId)) throw new TypeError("invalid request id");
    const rows = database
      .prepare(
        `SELECT payload FROM context_attempts_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? AND submission_id = ? AND request_id = ? ORDER BY sequence LIMIT 64`,
      )
      .all(...scopeValues(command.scope), command.scope.submissionId, command.requestId) as {
      payload: string;
    }[];
    return rows.map((row) => JSON.parse(row.payload) as CompactionAttempt);
  }
  const plan = command.kind === "attempt" ? command.attempt.plan : command.checkpoint.plan;
  checkPlan(plan);
  if (command.kind === "attempt") {
    const attempt = command.attempt;
    if (
      ![
        "proposed",
        "approved",
        "declined",
        "preparing",
        "cancelled",
        "failed",
        "stale",
        "no-progress",
        "committed",
      ].includes(attempt.status) ||
      typeof attempt.reason !== "string" ||
      attempt.reason.length > 4096
    )
      throw new TypeError("invalid compaction attempt");
    const previous = database
      .prepare("SELECT payload FROM context_attempts_v6 WHERE plan_id = ? AND status = ?")
      .get(plan.id, attempt.status) as { payload: string } | undefined;
    const payload = JSON.stringify(attempt);
    if (previous) {
      if (previous.payload !== payload) throw new Error("compaction attempt identity conflict");
      return;
    }
    database
      .prepare(
        "INSERT INTO context_attempts_v6(runtime_id, history_id, session_id, profile_id, submission_id, request_id, plan_id, status, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        ...scopeValues(plan.scope),
        plan.scope.submissionId,
        plan.requestId,
        plan.id,
        attempt.status,
        payload,
      );
    return;
  }
  const checkpoint = decodeCheckpoint(JSON.stringify(command.checkpoint));
  if (plan.sourceSequences.length === 0) throw new Error("compaction has no reducible history");
  const existing = applyCompactionCommand(database, {
    kind: "read",
    scope: plan.scope,
    id: plan.id,
  }) as CompactionCheckpoint | undefined;
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(checkpoint))
      throw new Error("compaction checkpoint identity conflict");
    return existing;
  }
  if ((readLatestCompaction(database, plan.scope)?.plan.id ?? null) !== plan.parentId)
    throw new Error("stale compaction parent");
  const last = database
    .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
    .get() as { value: string };
  if (last.value !== plan.sourceSequence) throw new Error("stale compaction source");
  const attempts = applyCompactionCommand(database, {
    kind: "attempts",
    scope: plan.scope,
    requestId: plan.requestId,
  }) as CompactionAttempt[];
  if (
    !attempts.some((attempt) => attempt.plan.id === plan.id && attempt.status === "approved") ||
    attempts.some(
      (attempt) =>
        attempt.plan.id === plan.id &&
        ["cancelled", "declined", "failed", "stale", "no-progress"].includes(attempt.status),
    )
  )
    throw new Error("compaction is not authorized for installation");
  if (plan.method === "summary") {
    if (checkpoint.summaryEffectId === null) throw new Error("summary has no effect receipt");
    const effect = database
      .prepare(
        "SELECT outcome FROM journal_effects WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ? AND submission_id = ? AND effect_id = ?",
      )
      .get(
        plan.scope.identity.runtimeId,
        plan.scope.identity.historyId,
        plan.scope.identity.sessionId,
        plan.scope.clientId,
        plan.scope.submissionId,
        checkpoint.summaryEffectId,
      ) as { outcome: string | null } | undefined;
    if (effect?.outcome !== "completed") throw new Error("summary effect is not known completed");
  } else if (checkpoint.summaryEffectId !== null)
    throw new Error("truncation cannot have a model effect");
  database
    .prepare(
      "INSERT INTO context_checkpoints_v6(runtime_id, history_id, session_id, profile_id, plan_id, parent_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(...scopeValues(plan.scope), plan.id, plan.parentId, JSON.stringify(checkpoint));
  applyCompactionCommand(database, {
    kind: "attempt",
    attempt: {
      plan,
      status: "committed",
      reason: "checkpoint installed; canonical history retained",
    },
  });
  return checkpoint;
}

export function compactionProjectionKey(scope: ConversationScope, requestId: string): string {
  return JSON.stringify([...scopeValues(scope), scope.clientId, scope.submissionId, requestId]);
}

export function compactionProjection(
  database: DatabaseSync,
  scope: ConversationScope,
  requestId: string,
): CompactionCheckpoint | undefined {
  const row = database
    .prepare("SELECT checkpoint_id FROM context_projections_v6 WHERE projection_key = ?")
    .get(compactionProjectionKey(scope, requestId)) as { checkpoint_id: string | null } | undefined;
  return row?.checkpoint_id
    ? (applyCompactionCommand(database, {
        kind: "read",
        scope,
        id: row.checkpoint_id,
      }) as CompactionCheckpoint)
    : undefined;
}

export function replacedCompactionSequences(
  database: DatabaseSync,
  scope: ConversationScope,
  checkpoint: CompactionCheckpoint | undefined,
): readonly string[] {
  const result = new Set<string>();
  const seen = new Set<string>();
  while (checkpoint) {
    if (seen.has(checkpoint.plan.id)) throw new Error("cyclic compaction ancestry");
    seen.add(checkpoint.plan.id);
    for (const sequence of checkpoint.plan.sourceSequences) result.add(sequence);
    checkpoint =
      checkpoint.plan.parentId === null
        ? undefined
        : (applyCompactionCommand(database, {
            kind: "read",
            scope,
            id: checkpoint.plan.parentId,
          }) as CompactionCheckpoint | undefined);
  }
  return [...result];
}
