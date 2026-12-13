import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { isRecord, oneOf } from "../../../protocol/src/value-guards.ts";
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { prepareConversationScope, type ConversationScope } from "./conversation.ts";

export interface CompactionPlan {
  readonly id: string;
  readonly scope: ConversationScope;
  readonly requestId: string;
  readonly sourceSequence: string;
  readonly parentId: string | null;
  readonly method: "summary" | "truncate" | "snapcompact";
  readonly boundary: "next-request" | "next-run";
  readonly providerId: string;
  readonly accountBindingId: string;
  readonly model: string;
  readonly configRevision: string;
  readonly sourceSequences: readonly string[];
  readonly retainedSequences: readonly string[];
  readonly originalReferences: readonly string[];
  readonly promptDigest: string;
  /** Planned again from the nearest checkpoint without provider items, because the carried ones left no room. */
  readonly basis?: "without-provider-items";
}
export interface CompactionCheckpoint {
  readonly plan: CompactionPlan;
  readonly text: string;
  readonly digest: string;
  readonly summaryEffectId: string | null;
  /** The submission that ran the summary when it was prepared ahead by an earlier one. */
  readonly summarySubmissionId?: string;
  /** Items the provider itself produced for the removed history (OpenAI `compaction`); replayed verbatim, only to the account and model that made them. Never shown or summarised. */
  readonly opaque?: readonly ControlObject[];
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
function scopeValues(scope: unknown): string[] {
  const checked = prepareConversationScope(scope);
  return [
    checked.identity.runtimeId,
    checked.identity.historyId,
    checked.identity.sessionId,
    checked.profileId,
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
const identifiers = (items: unknown): items is string[] =>
  Array.isArray(items) && items.length <= 1024 && items.every(identifier);
function checkPlan(plan: unknown): asserts plan is CompactionPlan {
  if (!isRecord(plan)) throw new TypeError("invalid compaction plan");
  scopeValues(plan["scope"]);
  const sourceSequences = plan["sourceSequences"];
  const retainedSequences = plan["retainedSequences"];
  if (
    ![
      plan["id"],
      plan["requestId"],
      plan["providerId"],
      plan["accountBindingId"],
      plan["model"],
      plan["configRevision"],
    ].every(identifier) ||
    typeof plan["sourceSequence"] !== "string" ||
    !/^[1-9][0-9]{0,127}$/u.test(plan["sourceSequence"]) ||
    (plan["parentId"] !== null && !identifier(plan["parentId"])) ||
    !oneOf(["summary", "truncate", "snapcompact"], plan["method"]) ||
    !oneOf(["next-request", "next-run"], plan["boundary"]) ||
    !identifiers(sourceSequences) ||
    !identifiers(retainedSequences) ||
    !identifiers(plan["originalReferences"]) ||
    new Set([...sourceSequences, ...retainedSequences]).size !==
      sourceSequences.length + retainedSequences.length ||
    (plan["basis"] !== undefined && plan["basis"] !== "without-provider-items") ||
    typeof plan["promptDigest"] !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(plan["promptDigest"]) ||
    Buffer.byteLength(JSON.stringify(plan)) > 65_536
  )
    throw new TypeError("invalid compaction plan");
}
function parsePayload(payload: string, label: string): unknown {
  try {
    return JSON.parse(payload);
  } catch {
    throw new Error(`stored compaction ${label} is not valid JSON`);
  }
}
/** Bound on the provider items one checkpoint stores (characters of their JSON). */
export const MAX_OPAQUE_BYTES = 4_000_000;

/** The items to replay verbatim, only when provider, account and model all match the ones that made them. */
export function replayableOpaque(
  checkpoint: CompactionCheckpoint | undefined,
  binding: { providerId: string; accountBindingId: string; model: string | undefined },
): readonly ControlObject[] | undefined {
  const plan = checkpoint?.plan;
  return plan?.providerId === binding.providerId &&
    plan.accountBindingId === binding.accountBindingId &&
    plan.model === binding.model
    ? checkpoint?.opaque
    : undefined;
}

const parentOf = (
  database: DatabaseSync,
  scope: ConversationScope,
  checkpoint: CompactionCheckpoint,
): CompactionCheckpoint | undefined =>
  checkpoint.plan.parentId === null
    ? undefined
    : readCheckpoint(database, scope, checkpoint.plan.parentId);

/** The newest checkpoint this binding can use: provider items another account or model cannot read are skipped, down to the nearest ancestor without them. */
export function readableCompaction(
  database: DatabaseSync,
  scope: ConversationScope,
  binding: { providerId: string; accountBindingId: string; model: string | undefined },
): CompactionCheckpoint | undefined {
  let checkpoint = readLatestCompaction(database, scope);
  while (checkpoint?.opaque !== undefined && replayableOpaque(checkpoint, binding) === undefined)
    checkpoint = parentOf(database, scope, checkpoint);
  return checkpoint;
}

/** A re-plan without provider items builds on the plain ancestor of `from`, past checkpoints whose sources it covers again. */
function replanParentOk(
  database: DatabaseSync,
  plan: CompactionPlan,
  from: CompactionCheckpoint | undefined,
): boolean {
  if (plan.basis !== "without-provider-items") return false;
  const covered = new Set(plan.sourceSequences);
  let checkpoint = from;
  for (; checkpoint?.opaque !== undefined; checkpoint = parentOf(database, plan.scope, checkpoint))
    if (!checkpoint.plan.sourceSequences.every((sequence) => covered.has(sequence))) return false;
  return (checkpoint?.plan.id ?? null) === plan.parentId;
}

function decodeCheckpoint(payload: string): CompactionCheckpoint {
  const checkpoint = parsePayload(payload, "checkpoint");
  if (!isRecord(checkpoint)) throw new Error("invalid compaction checkpoint");
  checkPlan(checkpoint["plan"]);
  const text = checkpoint["text"];
  const plan = checkpoint["plan"];
  if (
    typeof text !== "string" ||
    text.trim().length === 0 ||
    Buffer.byteLength(text) > (plan.method === "snapcompact" ? 1_000_000 : 65_536) ||
    checkpoint["digest"] !== compactionDigest(text) ||
    (checkpoint["summaryEffectId"] !== null && !identifier(checkpoint["summaryEffectId"])) ||
    (checkpoint["summarySubmissionId"] !== undefined &&
      !identifier(checkpoint["summarySubmissionId"])) ||
    (checkpoint["opaque"] !== undefined &&
      !(
        Array.isArray(checkpoint["opaque"]) &&
        checkpoint["opaque"].length > 0 &&
        checkpoint["opaque"].every(isRecord) &&
        JSON.stringify(checkpoint["opaque"]).length <= MAX_OPAQUE_BYTES
      ))
  )
    throw new Error("invalid compaction checkpoint");
  return {
    plan: checkpoint["plan"],
    text,
    digest: checkpoint["digest"],
    summaryEffectId: checkpoint["summaryEffectId"],
    ...(checkpoint["summarySubmissionId"] === undefined
      ? {}
      : { summarySubmissionId: checkpoint["summarySubmissionId"] }),
    ...(checkpoint["opaque"] === undefined
      ? {}
      : { opaque: checkpoint["opaque"] as readonly ControlObject[] }),
  };
}
const ATTEMPT_STATUSES = [
  "proposed",
  "approved",
  "declined",
  "preparing",
  "cancelled",
  "failed",
  "stale",
  "no-progress",
  "committed",
] as const;
function decodeAttempt(payload: string): CompactionAttempt {
  const attempt = parsePayload(payload, "attempt");
  if (
    !isRecord(attempt) ||
    !oneOf(ATTEMPT_STATUSES, attempt["status"]) ||
    typeof attempt["reason"] !== "string"
  )
    throw new Error("invalid compaction attempt");
  checkPlan(attempt["plan"]);
  return { plan: attempt["plan"], status: attempt["status"], reason: attempt["reason"] };
}
function readCheckpoint(
  database: DatabaseSync,
  scope: ConversationScope,
  id: string,
): CompactionCheckpoint | undefined {
  if (!identifier(id)) throw new TypeError("invalid checkpoint id");
  const row = database
    .prepare(
      `SELECT payload FROM context_checkpoints_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? AND plan_id = ?`,
    )
    .get(...scopeValues(scope), id) as { payload: string } | undefined;
  return row ? decodeCheckpoint(row.payload) : undefined;
}
function readAttempts(
  database: DatabaseSync,
  scope: ConversationScope,
  requestId: string,
): CompactionAttempt[] {
  if (!identifier(requestId)) throw new TypeError("invalid request id");
  const rows = database
    .prepare(
      `SELECT payload FROM context_attempts_v6 WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? AND submission_id = ? AND request_id = ? ORDER BY sequence LIMIT 64`,
    )
    .all(...scopeValues(scope), scope.submissionId, requestId) as { payload: string }[];
  return rows.map((row) => decodeAttempt(row.payload));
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
  if (command.kind === "read") return readCheckpoint(database, command.scope, command.id);
  if (command.kind === "attempts") return readAttempts(database, command.scope, command.requestId);
  const plan = command.kind === "attempt" ? command.attempt.plan : command.checkpoint.plan;
  checkPlan(plan);
  if (command.kind === "attempt") {
    const attempt = command.attempt;
    if (
      !oneOf(ATTEMPT_STATUSES, attempt.status) ||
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
  const existing = readCheckpoint(database, plan.scope, plan.id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(checkpoint))
      throw new Error("compaction checkpoint identity conflict");
    return existing;
  }
  // Provider items this binding cannot read were not projected, so a successor builds on the checkpoint that was, or (a re-plan) on its plain ancestor.
  const projected = readableCompaction(database, plan.scope, {
    providerId: plan.providerId,
    accountBindingId: plan.accountBindingId,
    model: plan.model,
  });
  if ((projected?.plan.id ?? null) !== plan.parentId && !replanParentOk(database, plan, projected))
    throw new Error("stale compaction parent");
  const last = database
    .prepare("SELECT value FROM conversation_meta_v1 WHERE key = 'last_sequence'")
    .get() as { value: string };
  if (last.value !== plan.sourceSequence) throw new Error("stale compaction source");
  const attempts = readAttempts(database, plan.scope, plan.requestId);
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
        checkpoint.summarySubmissionId ?? plan.scope.submissionId,
        checkpoint.summaryEffectId,
      ) as { outcome: string | null } | undefined;
    if (effect?.outcome !== "completed") throw new Error("summary effect is not known completed");
  } else if (checkpoint.summaryEffectId !== null)
    throw new Error("only a summary can have a model effect");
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
  return row?.checkpoint_id ? readCheckpoint(database, scope, row.checkpoint_id) : undefined;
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
        : readCheckpoint(database, scope, checkpoint.plan.parentId);
  }
  return [...result];
}
