import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import {
  HANDOFF_MESSAGE_ID,
  type SessionForkLink as ForkLink,
} from "../../../protocol/src/session-fork.ts";
import { isRecord } from "../../../protocol/src/value-guards.ts";
import { decodeAssistantText } from "./conversation.ts";
import { recordSessionHome } from "./session-home.ts";

/**
 * A fork copies the canonical conversation of one session, up to and including one message, into a
 * session that has no history yet. Only completed submissions and their conversation records are
 * copied, byte for byte (attachment blocks and image parts are part of the message content); effect
 * receipts, queue rows and stored originals are not, so nothing the source did is ever replayed.
 */
export interface ConversationForkInput {
  /** The session being forked. */
  readonly identity: EventHistoryIdentity;
  readonly profileId: string;
  /** The session that receives the copy; it must have no submissions. */
  readonly targetSessionId: string;
  readonly targetProfileId: string;
  /** `user-<submission>` or `assistant-<submission>`; `null` picks the last completed reply. */
  readonly messageId: string | null;
  /** The excerpt kept with the fork link is cut to this many characters. */
  readonly excerptChars: number;
}

interface ForkedSubmission {
  readonly clientId: string;
  readonly sourceSubmissionId: string;
  readonly submissionId: string;
  readonly admissionSequence: string;
  /** The latest assistant text of the copied submission; empty when only its user message was copied. */
  readonly assistantText: string;
}

export interface ConversationFork {
  /** The message the fork ends at, as it was named in the source session. */
  readonly messageId: string;
  readonly excerpt: string;
  readonly submissions: readonly ForkedSubmission[];
}

const LINK_PREFIX = "fork:";

interface SourceRow {
  readonly client_id: string;
  readonly submission_id: string;
  readonly admission_sequence: string;
  readonly completed: number;
  readonly payload_digest: string;
}

interface RecordRow {
  readonly record_id: string;
  readonly kind: string;
  readonly effect_id: string | null;
  readonly content_json: string;
  readonly provider_id: string | null;
  readonly account_binding_id: string | null;
  readonly opaque_json: string | null;
}

function refuse(message: string): never {
  throw new Error(message);
}

export function bump(database: DatabaseSync, table: string, key: string): string {
  const row = database.prepare(`SELECT value FROM ${table} WHERE key = ?`).get(key) as
    | { readonly value: string }
    | undefined;
  if (row === undefined) refuse("journal sequence metadata is missing");
  const next = (BigInt(row.value) + 1n).toString();
  database.prepare(`UPDATE ${table} SET value = ? WHERE key = ?`).run(next, key);
  return next;
}

function hasAssistant(records: readonly RecordRow[]): boolean {
  return records.some((record) => record.kind === "assistant-message");
}

function excerptOf(contentJson: string, limit: number): string {
  const flat = decodeAssistantText(contentJson).replace(/\s+/gu, " ").trim();
  return Array.from(flat).slice(0, limit).join("");
}

/** The caller holds the journal writer transaction. */
export function forkConversation(
  database: DatabaseSync,
  input: ConversationForkInput,
): ConversationFork {
  const { runtimeId, historyId, sessionId } = input.identity;
  const taken = database
    .prepare(
      "SELECT 1 AS present FROM journal_submissions WHERE runtime_id = ? AND history_id = ? AND session_id = ? LIMIT 1",
    )
    .get(runtimeId, historyId, input.targetSessionId);
  if (taken !== undefined) refuse("the fork target already has history");

  const rows = database
    .prepare(
      `SELECT conversation.client_id, conversation.submission_id, conversation.admission_sequence,
              conversation.completed, admission.payload_digest
       FROM conversation_submissions_v1 AS conversation
       JOIN journal_submissions AS admission
         ON admission.runtime_id = conversation.runtime_id
        AND admission.history_id = conversation.history_id
        AND admission.session_id = conversation.session_id
        AND admission.client_id = conversation.client_id
        AND admission.submission_id = conversation.submission_id
       WHERE conversation.runtime_id = ? AND conversation.history_id = ?
         AND conversation.session_id = ? AND conversation.profile_id = ?
       ORDER BY length(conversation.admission_sequence), conversation.admission_sequence`,
    )
    .all(runtimeId, historyId, sessionId, input.profileId) as unknown as SourceRow[];

  const recordsOf = (row: SourceRow): RecordRow[] =>
    database
      .prepare(
        `SELECT record_id, kind, effect_id, content_json, provider_id, account_binding_id, opaque_json
         FROM conversation_records_v1
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND client_id = ?
           AND submission_id = ? AND profile_id = ?
         ORDER BY length(sequence), sequence`,
      )
      .all(
        runtimeId,
        historyId,
        sessionId,
        row.client_id,
        row.submission_id,
        input.profileId,
      ) as unknown as RecordRow[];

  let end: number;
  let userOnly = false;
  if (input.messageId === null) {
    end = rows.findLastIndex((row) => row.completed === 1 && hasAssistant(recordsOf(row)));
    if (end < 0) refuse("the session has no completed message to fork from");
  } else if (input.messageId.startsWith("user-") || input.messageId.startsWith("assistant-")) {
    userOnly = input.messageId.startsWith("user-");
    const wanted = input.messageId.slice(userOnly ? 5 : 10);
    end = rows.findIndex((row) => row.submission_id === wanted);
    if (end < 0) refuse("that message is not part of this session");
    const target = rows[end] as SourceRow;
    if (!userOnly && (target.completed !== 1 || !hasAssistant(recordsOf(target))))
      refuse("that reply is not finished, so it cannot be forked from");
  } else {
    return refuse("the message to fork from is not a user or assistant message");
  }
  const last = rows[end] as SourceRow;
  const named = input.messageId ?? `assistant-${last.submission_id}`;
  const sources = rows.slice(0, end + 1).filter((row) => row === last || row.completed === 1);

  const copied: ForkedSubmission[] = [];
  let excerpt = "";
  for (const row of sources) {
    const onlyUser = userOnly && row === last;
    const records = recordsOf(row).filter((record) => !onlyUser || record.kind === "user-message");
    if (!records.some((record) => record.kind === "user-message")) continue;
    const submissionId = randomUUID();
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
        row.client_id,
        submissionId,
        row.payload_digest,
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
        row.client_id,
        submissionId,
        row.payload_digest,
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
        row.client_id,
        submissionId,
        input.targetProfileId,
        sequence,
      );
    for (const record of records) {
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
          row.client_id,
          submissionId,
          input.targetProfileId,
          record.record_id,
          record.kind,
          record.effect_id,
          record.content_json,
          record.provider_id,
          record.account_binding_id,
          record.opaque_json,
        );
    }
    const assistant = records.findLast((record) => record.kind === "assistant-message");
    const user = records.find((record) => record.kind === "user-message");
    if (row === last) {
      const shown = userOnly ? user : assistant;
      excerpt = shown === undefined ? "" : excerptOf(shown.content_json, input.excerptChars);
    }
    copied.push({
      clientId: row.client_id,
      sourceSubmissionId: row.submission_id,
      submissionId,
      admissionSequence: sequence,
      assistantText: assistant === undefined ? "" : decodeAssistantText(assistant.content_json),
    });
  }
  const link: Omit<ForkLink, "sessionId"> = {
    parentSessionId: sessionId,
    messageId: named,
    excerpt,
  };
  database
    .prepare("INSERT INTO journal_meta (key, value) VALUES (?, ?)")
    .run(`${LINK_PREFIX}${input.targetSessionId}`, JSON.stringify(link));
  recordSessionHome(
    database,
    { runtimeId, historyId, sessionId: input.targetSessionId },
    input.targetProfileId,
  );
  return { messageId: named, excerpt, submissions: copied };
}

/**
 * Creates `targetSessionId` as a handoff from the session `identity` names, homed on
 * `targetProfileId`; the link reads like a fork's, with this message id.
 */
export function linkHandoff(
  database: DatabaseSync,
  input: {
    readonly identity: EventHistoryIdentity;
    readonly targetSessionId: string;
    readonly targetProfileId: string;
    readonly excerpt: string;
  },
): void {
  const link: Omit<ForkLink, "sessionId"> = {
    parentSessionId: input.identity.sessionId,
    messageId: HANDOFF_MESSAGE_ID,
    excerpt: input.excerpt,
  };
  database
    .prepare("INSERT INTO journal_meta (key, value) VALUES (?, ?)")
    .run(`${LINK_PREFIX}${input.targetSessionId}`, JSON.stringify(link));
  recordSessionHome(
    database,
    { ...input.identity, sessionId: input.targetSessionId },
    input.targetProfileId,
  );
}

/** Every fork the journal knows, in no particular order. A damaged link is skipped, never the others. */
export function readForkLinks(database: DatabaseSync): ForkLink[] {
  const rows = database
    .prepare("SELECT key, value FROM journal_meta WHERE key LIKE ?")
    .all(`${LINK_PREFIX}%`) as unknown as { readonly key: string; readonly value: string }[];
  return rows.flatMap(({ key, value }) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
    if (
      !isRecord(parsed) ||
      typeof parsed["parentSessionId"] !== "string" ||
      typeof parsed["messageId"] !== "string" ||
      typeof parsed["excerpt"] !== "string"
    )
      return [];
    return [
      {
        sessionId: key.slice(LINK_PREFIX.length),
        parentSessionId: parsed["parentSessionId"],
        messageId: parsed["messageId"],
        excerpt: parsed["excerpt"],
      },
    ];
  });
}
