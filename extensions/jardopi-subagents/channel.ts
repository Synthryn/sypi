/**
 * jardopi-subagents/channel — the parent side of the child↔parent line protocol
 *.
 *
 * A subagent child runs headless (`--mode json -p`); its stdout is already a
 * stream of JSON-event lines that `usage.ts` (tokens) and `drilldown.ts` (tail)
 * scan. This layers a small typed control protocol on the SAME stream: a line
 * whose `type` names a jardopi control envelope is a request from the child; any
 * other line (pi's own `message_end` etc.) falls through untouched to the usage /
 * tail parsers. Replies flow back down the child's kept-open stdin.
 *
 * L1: extensions can't import each other, so the wire format is JSON-by-
 * convention — `jardopi-permissions` defines its own matching perm shapes. Only
 * the `type` string is the contract; keep the constants below byte-identical to
 * that extension's. Everything parsed off the wire is Typebox-gated, never
 * trusted raw; an unrecognized or malformed line is `undefined`, so telemetry and
 * control lines stay unambiguously distinguishable by their `type`.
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
// convention with jardopi-permissions — do not rename without updating both.
export const PERM_REQUEST = "jardopi.perm.request";
export const PERM_REPLY = "jardopi.perm.reply";
export const CHILD_MESSAGE = "jardopi.msg";
export const CHILD_MESSAGE_REPLY = "jardopi.msg.reply";
export const PARENT_NOTE = "jardopi.note";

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
  id: Type.String(),
  kind: Type.Union([Type.Literal("progress"), Type.Literal("question"), Type.Literal("confirm")]),
  text: Type.String(),
});

/** The parent→child answer, as it arrives in a `<id>.json` reply file (the
 *  child side of the blocking `question`/`confirm` round-trip validates its
 *  own reply, mirroring how jardopi-permissions gates its `perm.reply`). */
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

/**
 * Parse one child stdout line into a control envelope, or `undefined` when the
 * line is not a jardopi control line (pi's own events, usage/tail lines, blank
 * or malformed JSON). Never throws — a parse failure just means "not control",
 * so the caller falls through to the existing usage/tail handling unchanged.
 */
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

/** Build the decision reply written back down the child's stdin. */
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

/**
 * Parse a `note-*.json` file body into a `ParentNote`, or `undefined` when it
 * is blank, not JSON, or the wrong shape. Fail closed: the child's drain drops
 * an unparseable note file instead of delivering garbage. Never throws.
 */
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

/**
 * Parse a `<id>.json` reply-file body into a `MessageReply`, or `undefined` when
 * it is blank, not JSON, or the wrong shape. The child-side ask channel
 * calls this on every polled file; an unparseable file is ignored so the ask
 * still fails closed on its deadline rather than resuming on garbage. Never
 * throws.
 */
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
