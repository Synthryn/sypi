import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { decodeAssistantText, IMPORTED_BINDING, type ToolCard } from "./conversation.ts";
import { recordSessionHome } from "./session-home.ts";

/**
 * Session packs: the stored conversation of one session leaves the journal as plain rows
 * (`readPackSource`) and an imported pack enters it as a new session (`importConversation`).
 * Every round comes along, each tool result with the card its call showed, but like a fork no
 * effect receipt or stored original does, so nothing the source did is ever replayed.
 */
export interface PackedRecord {
  readonly recordId: string;
  readonly kind: "user-message" | "assistant-message" | "tool-result";
  readonly effectId: string | null;
  readonly contentJson: string;
  /** Kept so the provider's own reply shape stays readable; the account behind it never leaves. */
  readonly providerId: string | null;
  readonly opaqueJson: string | null;
}

/** One completed turn; a pack carries no submission, client or sequence ids of its source. */
export interface PackedSubmission {
  readonly records: readonly PackedRecord[];
  /** The cards of the turn's tool calls by effect id, as its transcript drew them; packing only. */
  readonly cards?: ReadonlyMap<string, ToolCard>;
}

/** A stored turn, with the ids its tool cards are read under. */
export interface SourceSubmission extends PackedSubmission {
  readonly clientId: string;
  readonly submissionId: string;
}

export interface PackSource {
  readonly profileId: string | null;
  readonly submissions: readonly SourceSubmission[];
}

const IMPORT_PREFIX = "import:";

interface SubmissionRow {
  readonly client_id: string;
  readonly submission_id: string;
  readonly admission_sequence: string;
  readonly profile_id: string;
}

interface RecordRow {
  readonly record_id: string;
  readonly kind: PackedRecord["kind"];
  readonly effect_id: string | null;
  readonly content_json: string;
  readonly provider_id: string | null;
  readonly opaque_json: string | null;
}

/** Completed submissions of one session of `profileId` with their records, oldest first. */
export function readPackSource(
  database: DatabaseSync,
  identity: EventHistoryIdentity,
  profileId: string,
): PackSource {
  const { runtimeId, historyId, sessionId } = identity;
  const rows = database
    .prepare(
      `SELECT client_id, submission_id, admission_sequence, profile_id
       FROM conversation_submissions_v1
       WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ? AND completed = 1
       ORDER BY length(admission_sequence), admission_sequence`,
    )
    .all(runtimeId, historyId, sessionId, profileId) as unknown as SubmissionRow[];
  const records = database.prepare(
    `SELECT record_id, kind, effect_id, content_json, provider_id, opaque_json
     FROM conversation_records_v1
     WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
       AND submission_id = ? AND profile_id = ?
     ORDER BY length(sequence), sequence`,
  );
  return {
    profileId: rows[0]?.profile_id ?? null,
    submissions: rows.map((row) => ({
      clientId: row.client_id,
      submissionId: row.submission_id,
      records: (
        records.all(
          runtimeId,
          historyId,
          sessionId,
          row.client_id,
          row.submission_id,
          row.profile_id,
        ) as unknown as RecordRow[]
      ).map((record) => ({
        recordId: record.record_id,
        kind: record.kind,
        effectId: record.effect_id,
        contentJson: record.content_json,
        providerId: record.provider_id,
        opaqueJson: record.opaque_json,
      })),
    })),
  };
}

/** The session an earlier import of `sourceSessionId` created, or the source itself when this journal holds it. */
export function findExisting(
  database: DatabaseSync,
  identity: Pick<EventHistoryIdentity, "runtimeId" | "historyId">,
  sourceSessionId: string,
): string | undefined {
  const held = database
    .prepare(
      "SELECT 1 AS present FROM journal_submissions WHERE runtime_id = ? AND history_id = ? AND session_id = ? LIMIT 1",
    )
    .get(identity.runtimeId, identity.historyId, sourceSessionId);
  if (held !== undefined) return sourceSessionId;
  const imports = database
    .prepare("SELECT key, value FROM journal_meta WHERE key LIKE ?")
    .all(`${IMPORT_PREFIX}%`) as unknown as { readonly key: string; readonly value: string }[];
  for (const { key, value } of imports) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (isRecord(parsed) && parsed["sourceSessionId"] === sourceSessionId)
        return key.slice(IMPORT_PREFIX.length);
    } catch {
      // A damaged marker names nothing.
    }
  }
  return undefined;
}

export interface ConversationImportInput {
  /** When the pack was made (ISO); the imported session keeps it as its start time. */
  readonly createdAt?: string;
  readonly identity: Pick<EventHistoryIdentity, "runtimeId" | "historyId">;
  /** The client the imported submissions belong to: the importer, never the pack's own. */
  readonly clientId: string;
  readonly targetSessionId: string;
  readonly targetProfileId: string;
  readonly sourceSessionId: string;
  readonly submissions: readonly PackedSubmission[];
}

export interface ConversationImport {
  /** The session of this journal the import is a fork of, when it already held the source. */
  readonly forkOf: string | undefined;
  readonly submissions: readonly {
    readonly clientId: string;
    readonly submissionId: string;
    readonly admissionSequence: string;
    readonly assistantText: string;
  }[];
}

function bump(database: DatabaseSync, table: string, key: string): string {
  const row = database.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key) as
    | { readonly value: string }
    | undefined;
  if (row === undefined) throw new Error("journal sequence metadata is missing");
  const next = (BigInt(row.value) + 1n).toString();
  database.prepare(`UPDATE ${table} SET value = ? WHERE key = ?`).run(next, key);
  return next;
}

/** The caller holds the journal writer transaction. Copies the pack's submissions into a session that has no history. */
export function importConversation(
  database: DatabaseSync,
  input: ConversationImportInput,
): ConversationImport {
  const { runtimeId, historyId } = input.identity;
  const taken = database
    .prepare(
      "SELECT 1 AS present FROM journal_submissions WHERE runtime_id = ? AND history_id = ? AND session_id = ? LIMIT 1",
    )
    .get(runtimeId, historyId, input.targetSessionId);
  if (taken !== undefined) throw new Error("the import target already has history");
  const forkOf = findExisting(database, input.identity, input.sourceSessionId);
  const copied: ConversationImport["submissions"][number][] = [];
  for (const submission of input.submissions) {
    const submissionId = randomUUID();
    const digest = createHash("sha256").update(JSON.stringify(submission.records)).digest("hex");
    const sequence = bump(database, "journal_meta", "last_sequence");
    database
      .prepare(
        `INSERT INTO journal_submissions (runtime_id, history_id, session_id, client_id, submission_id,
           payload_digest, admission_sequence) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runtimeId,
        historyId,
        input.targetSessionId,
        input.clientId,
        submissionId,
        digest,
        sequence,
      );
    database
      .prepare(
        `INSERT INTO journal_events (sequence, kind, runtime_id, history_id, session_id, client_id,
           submission_id, effect_id, payload_digest, outcome)
         VALUES (?, 'submission.admitted', ?, ?, ?, ?, ?, NULL, ?, NULL)`,
      )
      .run(
        sequence,
        runtimeId,
        historyId,
        input.targetSessionId,
        input.clientId,
        submissionId,
        digest,
      );
    database
      .prepare(
        `INSERT INTO conversation_submissions_v1 (runtime_id, history_id, session_id, client_id,
           submission_id, profile_id, admission_sequence, completed) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(
        runtimeId,
        historyId,
        input.targetSessionId,
        input.clientId,
        submissionId,
        input.targetProfileId,
        sequence,
      );
    for (const record of submission.records) {
      // A provider-less assistant row is not storable; the pack's own check refuses it earlier.
      const provider = record.providerId;
      database
        .prepare(
          `INSERT INTO conversation_records_v1 (sequence, runtime_id, history_id, session_id, client_id,
             submission_id, profile_id, record_id, kind, effect_id, content_json, provider_id,
             account_binding_id, opaque_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          bump(database, "conversation_meta_v1", "last_sequence"),
          runtimeId,
          historyId,
          input.targetSessionId,
          input.clientId,
          submissionId,
          input.targetProfileId,
          record.recordId,
          record.kind,
          record.effectId,
          record.contentJson,
          provider,
          provider === null ? null : IMPORTED_BINDING,
          // Provider state never crosses accounts; a tool result's slot holds only its card.
          provider !== null && record.kind === "tool-result" ? record.opaqueJson : null,
        );
    }
    const assistant = submission.records.findLast((record) => record.kind === "assistant-message");
    copied.push({
      clientId: input.clientId,
      submissionId,
      admissionSequence: sequence,
      assistantText: assistant === undefined ? "" : decodeAssistantText(assistant.contentJson),
    });
  }
  database
    .prepare("INSERT INTO journal_meta (key, value) VALUES (?, ?)")
    .run(
      `${IMPORT_PREFIX}${input.targetSessionId}`,
      JSON.stringify({ sourceSessionId: input.sourceSessionId }),
    );
  if (forkOf !== undefined)
    database.prepare("INSERT INTO journal_meta (key, value) VALUES (?, ?)").run(
      `fork:${input.targetSessionId}`,
      JSON.stringify({
        parentSessionId: forkOf,
        messageId: "import",
        excerpt: "",
      }),
    );
  recordSessionHome(
    database,
    { runtimeId, historyId, sessionId: input.targetSessionId },
    input.targetProfileId,
    input.createdAt,
  );
  return { forkOf, submissions: copied };
}
