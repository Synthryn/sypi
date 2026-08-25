/**
 * sypi-core/subagents/channel — the parent side of the child↔parent line protocol.
 *
 * A subagent child runs headless (`--mode json -p`); its stdout is already a
 * stream of JSON-event lines that `usage.ts` and `drilldown.ts` scan. This
 * layers a small typed control protocol on the same stream: a line whose
 * `type` names a sypi control envelope is a request from the child; any
 * other line falls through untouched. Replies go back via a per-child reply-file
 * dir, NOT stdin: stdin must close for `sypi --mode json` to build the prompt.
 *
 * Extensions can't import each other, so the wire format is JSON-by-
 * convention — `sypi-permissions` defines its own matching perm shapes;
 * keep the `type` constants below byte-identical to that extension's.
 * Everything parsed off the wire is Typebox-gated, never trusted raw.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";

/** Owner's decision on an escalated child ask. */
export type PermDecision = "allow" | "deny";

/** The permission query a child escalates (mirrors core `PermissionQuery`). */
export interface PermQuery {
  tool: string;
  command?: string;
  path?: string;
}

/** General child→parent message kinds. `progress` is non-blocking; `question`
 *  and `confirm` block on a reply the same way a permission ask does. */
export type ChildMessageKind = "progress" | "question" | "confirm";

// Wire `type` discriminants (child→parent up, parent→child down). Shared by
// convention with sypi-permissions — do not rename without updating both.
export const PERM_REQUEST = "sypi.perm.request";
export const PERM_REPLY = "sypi.perm.reply";
export const CHILD_MESSAGE = "sypi.msg";
export const CHILD_MESSAGE_REPLY = "sypi.msg.reply";
export const PARENT_NOTE = "sypi.note";
/** Typed cancellation metadata discriminant; no child acknowledgement follows. */
export const PARENT_CANCEL = "sypi.cancel";

/** Filename prefix for an unsolicited parent→child note in the reply dir —
 *  namespaced apart from ask-reply files (`ask-N.json`) so the two flows share
 *  the dir without ever consuming each other's files. */
export const NOTE_FILE_PREFIX = "note-";

/** A child's escalated permission ask (up). */
export interface PermRequest {
  type: typeof PERM_REQUEST;
  id: string;
  query: PermQuery;
}

/** A general child→parent message (up). */
export interface ChildMessage {
  type: typeof CHILD_MESSAGE;
  id: string;
  kind: ChildMessageKind;
  text: string;
}

/** Anything the parent's stdout dispatcher recognizes as a control line. */
export type ChildControl = PermRequest | ChildMessage;

/** The parent→child decision reply for a permission ask (down). */
export interface PermReply {
  type: typeof PERM_REPLY;
  id: string;
  decision: PermDecision;
}

/** The parent→child answer for a blocking general message (down). */
export interface MessageReply {
  type: typeof CHILD_MESSAGE_REPLY;
  id: string;
  answer: string;
}

/** An unsolicited parent→child note (down): op:send drops it as a
 *  `note-<seq>.json` file in the reply dir; the child drains it at its next
 *  turn boundary (or op:ask). Fire-and-forget — nothing flows back up. */
export interface ParentNote {
  type: typeof PARENT_NOTE;
  id: string;
  text: string;
}

/**
 * Typed cancellation metadata written before the parent sends SIGTERM.
 *
 * This is not a child acknowledgement protocol: production children do not
 * consume this file before the signal arrives. It records the cancellation
 * correlation id for compatible children and test harnesses; the signal is
 * what actually stops the child.
 */
export interface ParentCancelMetadata {
  type: typeof PARENT_CANCEL;
  id: string;
}

/** @deprecated Use {@link ParentCancelMetadata}; this metadata is not an ack. */
export type ParentCancelRequest = ParentCancelMetadata;

const PermQuerySchema = Type.Object({
  tool: Type.String(),
  command: Type.Optional(Type.String()),
  path: Type.Optional(Type.String()),
});

const PermRequestSchema = Type.Object({
  type: Type.Literal(PERM_REQUEST),
  id: Type.String(),
  query: PermQuerySchema,
});

const ChildMessageSchema = Type.Object({
  type: Type.Literal(CHILD_MESSAGE),
  id: Type.String({ maxLength: 128 }),
  kind: Type.Union([Type.Literal("progress"), Type.Literal("question"), Type.Literal("confirm")]),
  text: Type.String({ maxLength: 2_000 }),
});

/** The parent→child answer, as it arrives in a `<id>.json` reply file. */
const MessageReplySchema = Type.Object({
  type: Type.Literal(CHILD_MESSAGE_REPLY),
  id: Type.String(),
  answer: Type.String(),
});

/** An unsolicited parent note, as it arrives in a `note-<seq>.json` file. */
const ParentNoteSchema = Type.Object({
  type: Type.Literal(PARENT_NOTE),
  id: Type.String(),
  text: Type.String(),
});

const ParentCancelMetadataSchema = Type.Object({
  type: Type.Literal(PARENT_CANCEL),
  id: Type.String(),
});

/** Parse one child stdout line into a control envelope, or `undefined` when
 *  not a sypi control line. Never throws. */
export function parseChildControl(line: string): ChildControl | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (Check(PermRequestSchema, parsed)) return parsed;
  if (Check(ChildMessageSchema, parsed)) return parsed;
  return undefined;
}

/** Build the decision reply dropped in the child's reply-file dir. */
export function permReply(id: string, decision: PermDecision): PermReply {
  return { type: PERM_REPLY, id, decision };
}

/** Build the answer reply for a blocking general message. */
export function messageReply(id: string, answer: string): MessageReply {
  return { type: CHILD_MESSAGE_REPLY, id, answer };
}

/** Build an unsolicited parent→child note (op:send). The id doubles as the
 *  reply-dir filename stem, so it must carry the `note-` namespace prefix. */
export function parentNote(id: string, text: string): ParentNote {
  return { type: PARENT_NOTE, id, text };
}

/** Build typed parent→child cancellation metadata; does not await an ack. */
export function parentCancelMetadata(id: string): ParentCancelMetadata {
  return { type: PARENT_CANCEL, id };
}

/** @deprecated Use {@link parentCancelMetadata}; the child is stopped by signal. */
export function parentCancel(id: string): ParentCancelMetadata {
  return parentCancelMetadata(id);
}

/** Parse a `note-*.json` file body into a `ParentNote`, or `undefined` when
 *  blank/malformed — the child's drain drops it rather than delivering garbage. */
export function parseParentNote(contents: string): ParentNote | undefined {
  const trimmed = contents.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  return Check(ParentNoteSchema, parsed) ? parsed : undefined;
}

/** Parse parent cancellation metadata, or `undefined` when malformed. */
export function parseParentCancelMetadata(contents: string): ParentCancelMetadata | undefined {
  const trimmed = contents.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  return Check(ParentCancelMetadataSchema, parsed) ? parsed : undefined;
}

/** @deprecated Use {@link parseParentCancelMetadata}; metadata is not an ack. */
export function parseParentCancel(contents: string): ParentCancelMetadata | undefined {
  return parseParentCancelMetadata(contents);
}

/** Parse a `<id>.json` reply-file body into a `MessageReply`, or `undefined`
 *  when malformed — the ask then fails closed on its deadline. */
export function parseMessageReply(contents: string): MessageReply | undefined {
  const trimmed = contents.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  return Check(MessageReplySchema, parsed) ? parsed : undefined;
}

/** Human-readable one-liner for the owner's approval prompt. */
export function describeQuery(query: PermQuery): string {
  if (query.command !== undefined) return `\`${query.command}\``;
  if (query.path !== undefined) return `${query.tool} ${query.path}`;
  return query.tool;
}
