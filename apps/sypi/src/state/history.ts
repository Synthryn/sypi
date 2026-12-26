import type { BlockEntity, Entities, MessageEntity, ToolCallEntity } from "./entities.ts";

/** One saved message of a session's history, as a page of older history returns it. */
export interface HistoryMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
  /** The message is this tool call's card and has no text. */
  readonly call?: Omit<ToolCallEntity, "id" | "messageId">;
}

const blockIdOf = (id: string): string => `${id}:text`;

/** `entities` without the session's message `messageId` and its text; `entities` itself when it has none. */
export function withoutMessage(entities: Entities, sessionId: string, messageId: string): Entities {
  const session = entities.sessions[sessionId];
  const message = entities.messages[messageId];
  if (session === undefined || message?.sessionId !== sessionId) return entities;
  const { [messageId]: _message, ...messages } = entities.messages;
  const gone = new Set(message.blockIds);
  const blocks = Object.fromEntries(
    Object.entries(entities.blocks).filter(([id]) => !gone.has(id)),
  );
  const messageIds = session.messageIds.filter((id) => id !== messageId);
  return {
    ...entities,
    messages,
    blocks,
    sessions: { ...entities.sessions, [sessionId]: { ...session, messageIds } },
  };
}

/** `entities` already show the saved message as it is. */
function holds(entities: Pick<Entities, "blocks" | "toolCalls">, message: HistoryMessage): boolean {
  if (message.call === undefined)
    return entities.blocks[blockIdOf(message.id)]?.text === message.text;
  const held = entities.toolCalls[message.id];
  return held?.output === message.call.output && held.status === message.call.status;
}

/**
 * `entities` with `messages` as the session's saved history: they lead its message list, and the
 * history it held before is replaced. A message that stays keeps its object (nothing redraws for
 * it); a message whose id a live message already holds is skipped; returns `entities` itself when
 * nothing changed.
 */
export function withHistory(
  entities: Entities,
  sessionId: string,
  messages: readonly HistoryMessage[],
): Entities {
  const session = entities.sessions[sessionId];
  if (session === undefined) return entities;
  const before = session.historyIds ?? [];
  const held = new Set(before);
  const wanted = messages.filter(
    (message) => held.has(message.id) || entities.messages[message.id] === undefined,
  );
  const ids = wanted.map((message) => message.id);
  const same =
    ids.length === before.length &&
    ids.every((id, at) => id === before[at]) &&
    wanted.every((message) => holds(entities, message));
  if (same) return entities;

  const keep = new Set(ids);
  const dropped = new Set(before.filter((id) => !keep.has(id)));
  const withoutDropped = <T>(
    table: Readonly<Record<string, T>>,
    idOf: (id: string) => string,
  ): Record<string, T> =>
    dropped.size === 0
      ? { ...table }
      : Object.fromEntries(Object.entries(table).filter(([id]) => !dropped.has(idOf(id))));
  const nextMessages: Record<string, MessageEntity> = withoutDropped(entities.messages, (id) => id);
  const nextBlocks: Record<string, BlockEntity> = withoutDropped(entities.blocks, (id) =>
    id.endsWith(":text") ? id.slice(0, -":text".length) : id,
  );
  const nextCalls: Record<string, ToolCallEntity> = withoutDropped(entities.toolCalls, (id) => id);
  for (const message of wanted) {
    const blockId = blockIdOf(message.id);
    if (held.has(message.id) && holds({ blocks: nextBlocks, toolCalls: nextCalls }, message))
      continue;
    nextMessages[message.id] = {
      id: message.id,
      sessionId,
      role: message.role,
      blockIds: message.call === undefined ? [blockId] : [],
      toolCallIds: message.call === undefined ? [] : [message.id],
    };
    if (message.call !== undefined) {
      nextCalls[message.id] = { ...message.call, id: message.id, messageId: message.id };
      continue;
    }
    nextBlocks[blockId] = { id: blockId, messageId: message.id, kind: "text", text: message.text };
  }
  return {
    ...entities,
    messages: nextMessages,
    blocks: nextBlocks,
    toolCalls: nextCalls,
    sessions: {
      ...entities.sessions,
      [sessionId]: {
        ...session,
        historyIds: ids,
        messageIds: [...ids, ...session.messageIds.filter((id) => !held.has(id))],
      },
    },
  };
}
