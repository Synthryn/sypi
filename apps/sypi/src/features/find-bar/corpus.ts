import type { ClientState } from "../../state/client-store.ts";
import { visibleText, type View } from "../transcript/visible.ts";
import type { BlockEntity, MessageEntity, ToolCallEntity } from "../../state/entities.ts";

/** One searchable piece of text: a message's text block or one side of a tool call. */
export interface Segment {
  readonly id: string;
  readonly messageId: string;
  /** Position of the message in the session, oldest first. */
  readonly order: number;
  /** Set for tool call text. */
  readonly toolCallId?: string;
  readonly text: string;
}

interface Held {
  readonly message: MessageEntity;
  readonly blocks: readonly (BlockEntity | undefined)[];
  readonly calls: readonly (ToolCallEntity | undefined)[];
  readonly includeTools: boolean;
  readonly order: number;
  readonly segments: readonly Segment[];
}

const same = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, at) => value === b[at]);

function segmentsOf(
  message: MessageEntity,
  blocks: readonly (BlockEntity | undefined)[],
  calls: readonly (ToolCallEntity | undefined)[],
  includeTools: boolean,
  order: number,
  view: View | undefined,
): Segment[] {
  const found: Segment[] = [];
  // A request is drawn as typed; everything else is Markdown, searched as it looks.
  const read = (text: string): string =>
    view === undefined || message.role === "user" ? text : visibleText(text, view);
  for (const block of blocks) {
    if (block?.kind === "text" && block.text !== "") {
      found.push({ id: block.id, messageId: message.id, order, text: read(block.text) });
    }
  }
  if (!includeTools) return found;
  for (const call of calls) {
    if (call === undefined) continue;
    for (const [side, text] of [
      ["in", call.input],
      ["out", call.output],
    ] as const) {
      if (text !== "") {
        found.push({
          id: `${call.id}:${side}`,
          messageId: message.id,
          order,
          toolCallId: call.id,
          text,
        });
      }
    }
  }
  return found;
}

/**
 * The searchable text of a session, rebuilt only for the messages whose entities changed: an
 * unchanged message keeps its segments, so a search never walks text it has seen.
 */
export function createCorpus() {
  const held = new Map<string, Held>();
  let read: View | undefined;
  let memo:
    | {
        readonly state: ClientState["entities"];
        readonly sessionId: string;
        readonly includeTools: boolean;
        readonly segments: readonly Segment[];
      }
    | undefined;
  return {
    segments(state: ClientState, includeTools: boolean, view?: View): readonly Segment[] {
      if (view !== read) {
        read = view;
        held.clear();
        memo = undefined;
      }
      const sessionId = state.activeSessionId;
      if (sessionId === undefined) return [];
      const { entities } = state;
      if (
        memo?.state === entities &&
        memo.sessionId === sessionId &&
        memo.includeTools === includeTools
      ) {
        return memo.segments;
      }
      const ids = entities.sessions[sessionId]?.messageIds ?? [];
      const all: Segment[] = [];
      const keep = new Set<string>();
      ids.forEach((id, order) => {
        const message = entities.messages[id];
        // The history window's own note and gap lines are not conversation.
        if (message === undefined || id.startsWith("history:")) return;
        keep.add(id);
        const blocks = message.blockIds.map((blockId) => entities.blocks[blockId]);
        const calls = message.toolCallIds.map((callId) => entities.toolCalls[callId]);
        const before = held.get(id);
        const entry =
          before !== undefined &&
          before.message === message &&
          before.includeTools === includeTools &&
          before.order === order &&
          same(before.blocks, blocks) &&
          same(before.calls, calls)
            ? before
            : {
                message,
                blocks,
                calls,
                includeTools,
                order,
                segments: segmentsOf(message, blocks, calls, includeTools, order, view),
              };
        held.set(id, entry);
        for (const segment of entry.segments) all.push(segment);
      });
      for (const id of held.keys()) if (!keep.has(id)) held.delete(id);
      memo = { state: entities, sessionId, includeTools, segments: all };
      return all;
    },
    clear() {
      held.clear();
      memo = undefined;
    },
  };
}
