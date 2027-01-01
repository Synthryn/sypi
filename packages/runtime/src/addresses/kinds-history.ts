import { MAX_ATTACHMENT_BYTES } from "../sessions/attachments.ts";
import type { StoredAttachment } from "../sessions/stored-attachments.ts";
import { META_KINDS, type MetaAddress } from "../../../protocol/src/meta-address.ts";
import { renderTranscript, type TranscriptTurn } from "./kinds-session.ts";
import type { AddressKindSpec } from "./spec.ts";
import { AddressError, clipText, lineRange, listing, type AddressEntry } from "./types.ts";

export interface HistoryPort {
  /** Finished agents and imported sessions of one profile only, as a run in `sessionId` may read them. */
  list(
    profileId: string,
    sessionId: string,
  ): Promise<readonly { id: string; title: string; status: string }[]>;
  /** The stored messages, oldest first; undefined when `list` names none such. */
  transcript(
    id: string,
    profileId: string,
    sessionId: string,
  ): Promise<readonly TranscriptTurn[] | undefined>;
  /** The calling run's own session; undefined when it has no stored transcript. */
  own(sessionId: string, profileId: string): Promise<OwnTranscript | undefined>;
}

/** The journal keeps every message; a compaction only shortens what the model is sent. */
interface OwnTranscript {
  readonly turns: readonly TranscriptTurn[];
  /** Compactions of the model's context, oldest first. */
  readonly compactions: readonly { readonly replaced: number; readonly summary: string }[];
  /** The journal listing stopped before the session's first messages. */
  readonly earlierCut: boolean;
}

const SUMMARY_CHARS = 600;

function renderOwn(address: MetaAddress, own: OwnTranscript, full: boolean): string {
  const notes = full
    ? []
    : own.compactions.map(
        ({ replaced, summary }) =>
          `[compacted: ${replaced} earlier messages reach the model only as this summary: ${summary.slice(0, SUMMARY_CHARS)}${summary.length > SUMMARY_CHARS ? "…" : ""}]`,
      );
  if (own.earlierCut)
    notes.push(
      "[the oldest messages of this session are not available: only the newest were read from the journal]",
    );
  if (!full && own.compactions.length > 0)
    notes.push("[read @history/current/full for the messages as written]");
  const body = renderTranscript(address, own.turns);
  return notes.length === 0 ? body : `${notes.join("\n")}\n\n${body}`;
}

/** Stored transcripts: read only, never re-run, and only those of the run's own profile. */
export function historyKind(port: HistoryPort): AddressKindSpec {
  return {
    kind: "history",
    summary: META_KINDS.history,
    backing: "generated",
    selector: "opaque",
    async list(run) {
      return [
        { path: "current", detail: "this session's own transcript (current/full: as written)" },
        ...(await port.list(run.profileId, run.sessionId)).map((entry) => ({
          path: entry.id,
          detail: `${entry.status}  ${entry.title}`,
        })),
      ];
    },
    async read(run, address) {
      const [id, ...rest] = address.path.flatMap((part) => part.split("/"));
      if (id === undefined) return listing("history", await this.list(run));
      if (id === "current") {
        if (rest.length > 1 || (rest[0] !== undefined && rest[0] !== "full"))
          throw new AddressError("use @history/current or @history/current/full");
        const own = await port.own(run.sessionId, run.profileId);
        if (own === undefined)
          throw new AddressError("@history/current: this run has no stored transcript");
        return renderOwn(address, own, rest[0] === "full");
      }
      const messages = await port.transcript(id, run.profileId, run.sessionId);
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
    selector: "opaque",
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
      const question = address.query["q"];
      if (Object.keys(address.query).some((key) => key !== "q"))
        throw new AddressError("@attachments takes only ?q=<question>, for an image");
      if (question !== undefined && attachment.kind !== "image")
        throw new AddressError(`@attachments/${id}: ?q= asks about an image; this is not one`);
      if (attachment.kind === "image")
        return question === undefined
          ? `${head}\nThe image went to the model with the prompt; its bytes are not shown as text.`
          : // No second model call: only the run's own model may see the image, and tool results carry text.
            `${head}\nNo separate image analysis exists: the image reached you with the prompt as an image part. Answer from it yourself: ${question}\nIf it is no longer in your context, ask the user to attach it again.`;
      if (attachment.kind === "har")
        return `${head}\nA HAR capture is queried with the har tool; it is not stored as text.`;
      return `${head}\n\n${lineRange(clipText(attachment.text, MAX_ATTACHMENT_BYTES), address.range)}`;
    },
  };
}
