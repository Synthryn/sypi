import type { OutlineConfig } from "../../config/domains/outline.ts";
import { fill } from "../session-commands/model.ts";
import type { ClientState } from "../../state/client-store.ts";
import { joinBlocks } from "../transcript/failure.ts";

/** One request of the conversation, with how much work its reply did. */
export interface Turn {
  /** The user message's ID: what the transcript scrolls to. */
  readonly id: string;
  /** The first line of the request, cut to the preview length. */
  readonly title: string;
  readonly tools: number;
}

const NONE: readonly Turn[] = [];

const firstLine = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

let cached:
  | { ids: readonly string[]; messages: unknown; config: OutlineConfig; turns: readonly Turn[] }
  | undefined;

/**
 * The active session's turns, oldest first: each user message and the tool calls up to the next.
 * Recomputed only when messages change, not on every streamed text delta.
 */
export function selectTurns(state: ClientState, config: OutlineConfig): readonly Turn[] {
  const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds;
  if (ids === undefined) return NONE;
  const { messages } = state.entities;
  if (cached?.ids === ids && cached.messages === messages && cached.config === config) {
    return cached.turns;
  }
  const turns = compute(state, ids, config);
  cached = { ids, messages, config, turns };
  return turns;
}

function compute(
  state: ClientState,
  ids: readonly string[],
  config: OutlineConfig,
): readonly Turn[] {
  const turns: { id: string; title: string; tools: number }[] = [];
  for (const id of ids) {
    const message = state.entities.messages[id];
    if (message?.role === "user") {
      const line = firstLine(joinBlocks(state, id));
      const title =
        line.length > config.previewChars
          ? `${line.slice(0, config.previewChars - 1)}\u2026`
          : line;
      turns.push({ id, title: title === "" ? config.untitled : title, tools: 0 });
    } else if (message !== undefined && turns.length > 0) {
      const last = turns[turns.length - 1];
      if (last !== undefined) last.tools += message.toolCallIds.length;
    }
  }
  return turns.length === 0 ? NONE : turns;
}

export const sameTurns = (a: readonly Turn[], b: readonly Turn[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((turn, at) => {
      const other = b[at];
      return other?.id === turn.id && other.title === turn.title && other.tools === turn.tools;
    }));

/** "3 tools", "1 tool", or nothing for a turn that used none. */
export const toolsText = (turn: Turn, config: OutlineConfig): string =>
  turn.tools === 0
    ? ""
    : turn.tools === 1
      ? config.toolLabel
      : fill(config.toolsLabel, { n: turn.tools });
