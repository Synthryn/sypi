import type { ToolKind } from "../../config/domains/tools.ts";
import type {
  ApprovalEntity,
  BlockEntity,
  Entities,
  ToolCallEntity,
} from "../../state/entities.ts";
import { filePathOf, kindOf, parseCall } from "../tool-cards/model.ts";

/** What a step of the timeline is; each kind can be filtered in or out. */
export const EVENT_KINDS = ["message", "tool", "edit", "approval", "error"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** One step of a session. Structure only: texts and durations are looked up for the rows on screen. */
export interface TimelineEvent {
  readonly id: string;
  readonly kind: EventKind;
  readonly messageId: string;
  readonly role?: "user" | "assistant" | "system";
  readonly toolCallId?: string;
  readonly approvalId?: string;
  /** The card family of a tool event, kept on a failed one too (its kind is then `error`). */
  readonly tool?: ToolKind;
  /** The file a read, edit or write touched; empty for anything else. */
  readonly file: string;
  /** The user message this step belongs to, counted from 1; 0 before the first. */
  readonly turn: number;
}

const NONE: readonly TimelineEvent[] = [];

/** Tool calls are immutable entities, so the file a call names is worked out once. */
const files = new WeakMap<ToolCallEntity, { tool: ToolKind; file: string }>();

function describe(call: ToolCallEntity): { tool: ToolKind; file: string } {
  const known = files.get(call);
  if (known !== undefined) return known;
  const tool = kindOf(call.name);
  const made = { tool, file: filePathOf(tool, parseCall(call.name, call.input)) };
  files.set(call, made);
  return made;
}

let cached:
  | {
      ids: readonly string[];
      messages: unknown;
      toolCalls: unknown;
      approvals: unknown;
      events: readonly TimelineEvent[];
    }
  | undefined;

/**
 * The steps of `sessionId`, oldest first: each message, its tool calls (a call that asked for
 * approval is preceded by the approval) and any provider failure. Recomputed only when messages,
 * tool calls or approvals change, never on a streamed text delta or a timing tick.
 */
export function timelineOf(entities: Entities, sessionId: string): readonly TimelineEvent[] {
  const ids = entities.sessions[sessionId]?.messageIds;
  if (ids === undefined) return NONE;
  const { messages, toolCalls, approvals } = entities;
  if (
    cached?.ids === ids &&
    cached.messages === messages &&
    cached.toolCalls === toolCalls &&
    cached.approvals === approvals
  ) {
    return cached.events;
  }
  const events = compute(entities, sessionId, ids);
  cached = { ids, messages, toolCalls, approvals, events };
  return events;
}

const hasText = (blocks: Entities["blocks"], ids: readonly string[]): boolean =>
  ids.some((id) => (blocks[id] as BlockEntity | undefined)?.kind === "text");

function compute(
  entities: Entities,
  sessionId: string,
  ids: readonly string[],
): readonly TimelineEvent[] {
  const byCall = new Map<string, ApprovalEntity>();
  const loose: ApprovalEntity[] = [];
  for (const approval of Object.values(entities.approvals)) {
    if (approval.sessionId !== sessionId) continue;
    if (approval.toolCallId === undefined) loose.push(approval);
    else byCall.set(approval.toolCallId, approval);
  }
  const events: TimelineEvent[] = [];
  let turn = 0;
  for (const id of ids) {
    const message = entities.messages[id];
    if (message === undefined) continue;
    if (message.role === "user") turn++;
    if (message.role !== "assistant" || hasText(entities.blocks, message.blockIds)) {
      events.push({
        id: `m:${id}`,
        kind: "message",
        messageId: id,
        role: message.role,
        file: "",
        turn,
      });
    }
    for (const callId of message.toolCallIds) {
      const call = entities.toolCalls[callId];
      if (call === undefined) continue;
      const approval = byCall.get(callId);
      if (approval !== undefined) {
        byCall.delete(callId);
        events.push({
          id: `a:${approval.id}`,
          kind: "approval",
          messageId: id,
          toolCallId: callId,
          approvalId: approval.id,
          file: "",
          turn,
        });
      }
      const { tool, file } = describe(call);
      const failed = call.status === "failed";
      events.push({
        id: `t:${callId}`,
        kind: failed ? "error" : tool === "edit" || tool === "write" ? "edit" : "tool",
        messageId: id,
        toolCallId: callId,
        tool,
        file,
        turn,
      });
    }
    if (message.failure !== undefined) {
      events.push({
        id: `e:${id}`,
        kind: "error",
        messageId: id,
        role: message.role,
        file: "",
        turn,
      });
    }
  }
  for (const approval of [...loose, ...byCall.values()]) {
    events.push({
      id: `a:${approval.id}`,
      kind: "approval",
      messageId: ids.at(-1) ?? "",
      ...(approval.toolCallId === undefined ? {} : { toolCallId: approval.toolCallId }),
      approvalId: approval.id,
      file: "",
      turn,
    });
  }
  return events.length === 0 ? NONE : events;
}

export interface Visible {
  readonly list: readonly TimelineEvent[];
  /** Position in `list` by event id. */
  readonly index: ReadonlyMap<string, number>;
}

let filtered: { events: readonly TimelineEvent[]; mask: string; result: Visible } | undefined;

/** The events whose kind is shown. Same inputs give the same object. */
export function visibleEvents(
  events: readonly TimelineEvent[],
  shown: Readonly<Record<EventKind, boolean>>,
): Visible {
  const mask = EVENT_KINDS.map((kind) => (shown[kind] ? "1" : "0")).join("");
  if (filtered?.events === events && filtered.mask === mask) return filtered.result;
  const list = events.filter((event) => shown[event.kind]);
  const result = { list, index: new Map(list.map((event, at) => [event.id, at])) };
  filtered = { events, mask, result };
  return result;
}

/**
 * Where the event with `id` sits in the visible list; when its kind is filtered out, the first
 * visible event after it (the last one when there is none). -1 for an empty list.
 */
export function positionOf(
  all: readonly TimelineEvent[],
  visible: Visible,
  shown: Readonly<Record<EventKind, boolean>>,
  id: string | undefined,
): number {
  if (visible.list.length === 0) return -1;
  const at = visible.index.get(id ?? "");
  if (at !== undefined) return at;
  const whole = all.findIndex((event) => event.id === id);
  if (whole < 0) return 0;
  const later = all.slice(whole + 1).find((event) => shown[event.kind]);
  return later === undefined ? visible.list.length - 1 : (visible.index.get(later.id) ?? 0);
}

export interface KindStat {
  readonly tool: ToolKind;
  readonly count: number;
  readonly ms: number;
}

export interface FileStat {
  readonly path: string;
  readonly reads: number;
  readonly changes: number;
}

export interface Stats {
  readonly events: number;
  readonly turns: number;
  readonly toolCalls: number;
  readonly totalMs: number;
  /** Tool kinds by time spent, longest first. */
  readonly kinds: readonly KindStat[];
  /** Files read or changed, most touched first. */
  readonly files: readonly FileStat[];
  readonly longestMs: number;
}

let statted: { events: readonly TimelineEvent[]; timings: unknown; stats: Stats } | undefined;

/** Time per tool kind and the files touched; recomputed when events or timings change. */
export function statsOf(events: readonly TimelineEvent[], entities: Entities): Stats {
  const { toolTimings } = entities;
  if (statted?.events === events && statted.timings === toolTimings) return statted.stats;
  const kinds = new Map<ToolKind, { count: number; ms: number }>();
  const touched = new Map<string, { reads: number; changes: number }>();
  let turns = 0;
  let toolCalls = 0;
  let totalMs = 0;
  let longestMs = 0;
  for (const event of events) {
    turns = Math.max(turns, event.turn);
    if (event.tool === undefined || event.toolCallId === undefined) continue;
    toolCalls++;
    const ms = toolTimings[event.toolCallId]?.elapsedMs ?? 0;
    totalMs += ms;
    longestMs = Math.max(longestMs, ms);
    const kind = kinds.get(event.tool) ?? { count: 0, ms: 0 };
    kinds.set(event.tool, { count: kind.count + 1, ms: kind.ms + ms });
    if (event.file !== "") {
      const file = touched.get(event.file) ?? { reads: 0, changes: 0 };
      if (event.tool === "read") file.reads++;
      else file.changes++;
      touched.set(event.file, file);
    }
  }
  const stats: Stats = {
    events: events.length,
    turns,
    toolCalls,
    totalMs,
    longestMs,
    kinds: [...kinds]
      .map(([tool, kind]) => ({ tool, ...kind }))
      .toSorted((a, b) => b.ms - a.ms || b.count - a.count),
    files: [...touched]
      .map(([path, file]) => ({ path, ...file }))
      .toSorted(
        (a, b) => b.reads + b.changes - (a.reads + a.changes) || a.path.localeCompare(b.path),
      ),
  };
  statted = { events, timings: toolTimings, stats };
  return stats;
}

let counted:
  | { events: readonly TimelineEvent[]; counts: Readonly<Record<EventKind, number>> }
  | undefined;

/** How many events of each kind the session has, whatever is filtered. */
export function countsOf(events: readonly TimelineEvent[]): Readonly<Record<EventKind, number>> {
  if (counted?.events === events) return counted.counts;
  const counts = { message: 0, tool: 0, edit: 0, approval: 0, error: 0 };
  for (const event of events) counts[event.kind]++;
  counted = { events, counts };
  return counts;
}

/** Strongest first: what a scrubber cell standing for several events shows. */
const STRENGTH: readonly EventKind[] = ["error", "edit", "approval", "tool", "message"];

let bucketed: { visible: Visible; cells: number; kinds: readonly EventKind[] } | undefined;

/**
 * The kind each of `cells` scrubber cells shows: the strongest kind among the events it covers.
 * Cell `i` covers events `[floor(i * n / cells), floor((i + 1) * n / cells))`.
 */
export function bucketKinds(visible: Visible, cells: number): readonly EventKind[] {
  if (bucketed?.visible === visible && bucketed.cells === cells) return bucketed.kinds;
  const total = visible.list.length;
  const count = Math.min(cells, total);
  const kinds: EventKind[] = [];
  for (let cell = 0; cell < count; cell++) {
    let best = STRENGTH.length - 1;
    const end = Math.floor(((cell + 1) * total) / count);
    for (let at = Math.floor((cell * total) / count); at < end; at++) {
      const kind = visible.list[at]?.kind;
      const rank = kind === undefined ? best : STRENGTH.indexOf(kind);
      if (rank < best) best = rank;
    }
    kinds.push(STRENGTH[best] ?? "message");
  }
  bucketed = { visible, cells, kinds };
  return kinds;
}
