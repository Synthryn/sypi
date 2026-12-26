import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import { dropImages, userImages } from "../sessions/image-parts.ts";
import { resultStrings } from "../plugins/request-results.ts";
import { smuggledNote } from "../redaction/hidden-text.ts";
import { recordText, type AdmittedSubmission } from "./request-records.ts";
import type { ConversationRecord } from "../storage/conversation.ts";
import type { OpenJournal } from "../storage/journal.ts";
import type { ContextSettings } from "../profiles/context-settings.ts";

const recordBytes = (record: ConversationRecord): number =>
  Buffer.byteLength(JSON.stringify(record.content));

/**
 * Leaves the oldest images out of this request, one user message at a time, until the stored
 * conversation fits `limit` bytes (0 is no limit). The newest message with images is always kept
 * whole, and the stored records stay as they are.
 */
export function dropOldImages(
  records: readonly ConversationRecord[],
  limit: number,
): { readonly records: readonly ConversationRecord[]; readonly changed: ReadonlySet<string> } {
  const changed = new Set<string>();
  if (limit <= 0) return { records, changed };
  let total = records.reduce((sum, record) => sum + recordBytes(record), 0);
  if (total <= limit) return { records, changed };
  const out = [...records];
  const withImages = out.flatMap((record, at) => {
    const text = record.kind === "user-message" ? textOf(record.content) : undefined;
    return text !== undefined && userImages(text) !== undefined ? [at] : [];
  });
  for (const at of withImages.slice(0, -1)) {
    if (total <= limit) break;
    const record = out[at] as ConversationRecord;
    const content = record.content as ControlObject;
    const next: ConversationRecord = {
      ...record,
      content: { ...content, text: dropImages(textOf(content) ?? "") },
    };
    total += recordBytes(next) - recordBytes(record);
    out[at] = next;
    changed.add(record.sequence);
  }
  return { records: out, changed };
}

export const STOPPED_NOTE =
  "Note: the user stopped the previous message before its reply was finished. Do not continue that task unless the user asks for it again.";
const afterStop = new WeakSet<object>();

/** Remembers, for this turn, that the user stopped the turn before it. `views` are oldest first. */
export function noteStop(
  admitted: AdmittedSubmission,
  views: readonly { readonly submissionId: string; readonly status: string }[],
): void {
  const own = admitted.admission.scope.submissionId;
  if (views.findLast((view) => view.submissionId !== own)?.status === "stopped")
    afterStop.add(admitted);
}

/** The line for the turn that follows a stopped one. */
export const stopNote = (admitted: AdmittedSubmission): string | undefined =>
  afterStop.has(admitted) ? STOPPED_NOTE : undefined;

const textOf = (content: unknown): string | undefined =>
  typeof content === "object" && content !== null && "text" in content
    ? typeof content.text === "string"
      ? content.text
      : undefined
    : undefined;

const plural = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? "" : "s"}`;

/**
 * A line saying how long the session was idle, for the first request after a pause of at least
 * `timeNoteMinutes`; `undefined` when the note is off, the session is new or the pause was shorter.
 * Reads the time of the previous request without noting this one.
 */
export async function timeNote(
  journal: OpenJournal,
  identity: EventHistoryIdentity,
  settings: ContextSettings,
  nowMs: number,
): Promise<string | undefined> {
  if (settings.timeNote !== "on") return undefined;
  const previous = await journal.stampProviderRequest(identity, null);
  if (previous === undefined) return undefined;
  const minutes = Math.floor((nowMs - previous) / 60_000);
  if (minutes < settings.timeNoteMinutes) return undefined;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const parts =
    days > 0
      ? [plural(days, "day"), ...(hours > 0 ? [plural(hours, "hour")] : [])]
      : hours > 0
        ? [plural(hours, "hour"), ...(minutes % 60 > 0 ? [plural(minutes % 60, "minute")] : [])]
        : [plural(minutes, "minute")];
  return `Time note: ${parts.join(" ")} passed since the previous message in this session.`;
}

/**
 * The record as the model gets it when its text holds characters nobody can see: the same text,
 * unchanged so an edit still matches the file, with a line beside it that says they are there.
 */
export function withSmuggledNote(record: ConversationRecord): ConversationRecord {
  if (record.kind === "user-message") {
    const text = recordText(record);
    const note = smuggledNote(text);
    if (note === undefined) return record;
    return Object.freeze({
      ...record,
      content: Object.freeze({ ...(record.content as ControlObject), text: `${text}\n\n${note}` }),
    });
  }
  if (record.kind !== "tool-result") return record;
  const content = record.content as ControlObject;
  const note = smuggledNote(resultStrings(content).join("\n"));
  if (note === undefined) return record;
  return Object.freeze({ ...record, content: Object.freeze({ ...content, unicodeNotice: note }) });
}
