import type {
  HistoryPosition,
  HistoryRead,
  HistoryRecordPart,
} from "../../sessions/history-page.ts";
import { conversationTextLimits, type ConversationTextPart } from "../conversation-text.ts";
import { isConversationSearchQuery } from "../conversation-search.ts";
import { decodeAssistantText } from "../conversation.ts";
import { MAX_SEQUENCE_DIGITS, sequenceValue } from "./events.ts";
import { HISTORY_ANCHOR_INDEX } from "./schema.ts";
import { type Database, type JournalCommand, type RawConversationSearchMessage } from "./types.ts";
import { historyCut } from "./history-cut.ts";
import { readAdmissionMetadata } from "./submissions.ts";
import { checkSessionDiscoveryScope } from "./discovery.ts";
import {
  assertConversationScope,
  conversationScopeValues,
  conversationSequence,
} from "./conversation-records.ts";
import { validSequenceCut, validIdentifier } from "./validators.ts";

export function readConversationAdmissionsPage(
  database: Database,
  command: Extract<JournalCommand, { type: "conversation-admissions-page" }>,
) {
  const { identity, clientId, afterSequence } = command;
  const latest = sequenceValue(database);
  const sequenceCut = command.sequenceCut ?? latest;
  if (
    !validSequenceCut(sequenceCut) ||
    BigInt(sequenceCut) > BigInt(latest) ||
    (afterSequence !== null &&
      (!validSequenceCut(afterSequence) ||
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
      !validSequenceCut(row.admission_sequence) ||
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

/** A page stops growing here, so a page of long parts still fits one frame. */
const MAX_PAGE_BYTES = 98_304;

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
       records.client_id,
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
    client_id: string;
    admission_sequence: string;
    journal_sequence: string | null;
  }[];
  // INDEXED BY: one seek per kind to the turn's next message.
  const following = (row: (typeof rows)[number]): string | null => {
    const found = ["user-message", "assistant-message"].flatMap((kind) => {
      const next = database
        .prepare(
          `SELECT sequence FROM conversation_records_v1 INDEXED BY ${HISTORY_ANCHOR_INDEX}
         WHERE runtime_id = ? AND history_id = ? AND session_id = ? AND profile_id = ?
           AND submission_id = ? AND kind = '${kind}' AND client_id = ?
           AND (length(sequence), sequence) > (?, ?)
         ORDER BY length(sequence), sequence LIMIT 1`,
        )
        .get(
          identity.runtimeId,
          identity.historyId,
          identity.sessionId,
          profileId,
          row.submission_id,
          row.client_id,
          row.sequence.length,
          row.sequence,
        ) as { sequence: string } | undefined;
      return next === undefined ? [] : [next.sequence];
    });
    const [first, second] = found;
    if (first === undefined) return null;
    return second === undefined || BigInt(first) < BigInt(second) ? first : second;
  };
  if (before !== null && before.end !== null && rows[0]?.sequence !== before.sequence)
    throw new Error("history continuation unavailable");
  const entries: HistoryRecordPart[] = [];
  let pageBytes = 0;
  let position: HistoryPosition | null = null;
  for (const row of rows) {
    if (entries.length === limit || pageBytes >= MAX_PAGE_BYTES) break;
    if (
      !validSequenceCut(row.sequence) ||
      row.sequence === "0" ||
      row.admission_sequence !== row.journal_sequence
    )
      throw new Error("history admission unavailable");
    const bytes = Buffer.from(decodeAssistantText(row.content_json), "utf8");
    let end = row.sequence === before?.sequence ? (before.end ?? bytes.length) : bytes.length;
    if (end > bytes.length || (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80))
      throw new Error("invalid history byte boundary");
    const until = following(row);
    do {
      const start = historyCut(bytes, end);
      const messageId = `${row.kind === "user-message" ? "user" : "assistant"}-${row.submission_id}`;
      entries.push({
        id: `history-${row.sequence}-${start}`,
        messageId,
        kind: row.kind === "user-message" ? "user" : "assistant",
        content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
          bytes.subarray(start, end),
        ),
        record: {
          clientId: row.client_id,
          submissionId: row.submission_id,
          sequence: row.sequence,
          until,
          last: end === bytes.length,
        },
      });
      pageBytes += end - start;
      position = { sequence: row.sequence, end: start === 0 ? null : start };
      end = start;
    } while (end > 0 && entries.length < limit && pageBytes < MAX_PAGE_BYTES);
  }
  const oldestSequence = position?.sequence;
  const more =
    position !== null &&
    (position.end !== null ||
      (oldestSequence !== undefined &&
        rows.some((row) => BigInt(row.sequence) < BigInt(oldestSequence))));
  return { entries: entries.toReversed(), before: more ? position : null, from };
}

export function readConversationTextPage(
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
    !validSequenceCut(sequenceCut) ||
    !validSequenceCut(afterSequence) ||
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
    if (!validSequenceCut(row.sequence) || row.sequence === "0")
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

export function readConversationMessageSearchPage(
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
    !validSequenceCut(sequenceCut) ||
    BigInt(sequenceCut) > BigInt(latest) ||
    (command.sequenceCut === null && afterSequence !== null) ||
    (afterSequence !== null &&
      (!validSequenceCut(afterSequence) ||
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
         AND message.session_id NOT IN (SELECT value FROM json_each(?))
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
      JSON.stringify(command.without),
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
      !validIdentifier(row.session_id) ||
      !validIdentifier(row.submission_id) ||
      !validIdentifier(row.profile_id) ||
      !validSequenceCut(row.admission_sequence) ||
      row.admission_sequence === "0" ||
      !validSequenceCut(row.message_sequence) ||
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
