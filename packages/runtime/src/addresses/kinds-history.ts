import { MAX_ATTACHMENT_BYTES } from "../sessions/attachments.ts";
import type { StoredAttachment } from "../sessions/stored-attachments.ts";
import { META_KINDS } from "../../../protocol/src/meta-address.ts";
import { renderTranscript, type TranscriptTurn } from "./kinds-session.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressEntry } from "./types.ts";

export interface HistoryPort {
  /** Finished agents and imported sessions of one profile only. */
  list(profileId: string): Promise<readonly { id: string; title: string; status: string }[]>;
  /** The stored messages, oldest first; undefined when none such belongs to that profile. */
  transcript(id: string, profileId: string): Promise<readonly TranscriptTurn[] | undefined>;
}

/** Stored transcripts: read only, never re-run, and only those of the run's own profile. */
export function historyKind(port: HistoryPort): AddressKindSpec {
  return {
    kind: "history",
    summary: META_KINDS.history,
    backing: "generated",
    selector: "opaque",
    async list(run) {
      return (await port.list(run.profileId)).map((entry) => ({
        path: entry.id,
        detail: `${entry.status}  ${entry.title}`,
      }));
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("history", await this.list(run));
      const messages = await port.transcript(id, run.profileId);
      if (messages === undefined) throw new AddressError(`@history/${id}: no such transcript`);
      return renderTranscript(address, messages);
    },
  };
}

export interface AttachmentsPort {
  /** The attachments of one session's prompts in order; undefined when no such session is in that profile. */
  list(sessionId: string, profileId: string): Promise<readonly StoredAttachment[] | undefined>;
}

const kib = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1024))} KiB`;

function describe(attachment: StoredAttachment): string {
  if (attachment.kind === "image")
    return `image  ${attachment.name} (${attachment.mimeType}, ${kib(attachment.bytes)})`;
  if (attachment.kind === "har") return `har  ${attachment.path} (${attachment.entries} entries)`;
  const lines = attachment.from === undefined ? "" : `:${attachment.from}-${attachment.to}`;
  return `file  ${attachment.path}${lines}${attachment.truncated ? " (cut)" : ""}`;
}

/** The files and images of this session's own prompts, as they were sent. */
export function attachmentsKind(port: AttachmentsPort): AddressKindSpec {
  const all = async (sessionId: string, profileId: string) => {
    const found = await port.list(sessionId, profileId);
    if (found === undefined)
      throw new AddressError("@attachments: this session has no stored prompts");
    return found;
  };
  return {
    kind: "attachments",
    summary: META_KINDS.attachments,
    backing: "generated",
    selector: "lines",
    async list(run): Promise<readonly AddressEntry[]> {
      return (await all(run.sessionId, run.profileId)).map((attachment, index) => ({
        path: String(index + 1),
        detail: describe(attachment),
      }));
    },
    async read(run, address) {
      const [id] = address.path;
      if (id === undefined) return listing("attachments", await this.list(run));
      const attachments = await all(run.sessionId, run.profileId);
      const attachment = /^[1-9]\d{0,5}$/u.test(id) ? attachments[Number(id) - 1] : undefined;
      if (attachment === undefined)
        throw new AddressError(`@attachments/${id}: no such attachment`);
      const head = `attachment ${id}: ${describe(attachment)}`;
      if (attachment.kind === "image")
        return `${head}\nThe image went to the model with the prompt; its bytes are not shown as text.`;
      if (attachment.kind === "har")
        return `${head}\nA HAR capture is queried with the har tool; it is not stored as text.`;
      return `${head}\n\n${lineRange(clipText(attachment.text, MAX_ATTACHMENT_BYTES), address.range)}`;
    },
  };
}
