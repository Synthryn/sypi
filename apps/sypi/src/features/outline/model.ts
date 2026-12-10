import type { OutlineConfig } from "../../config/domains/outline.ts";
import type { ClientState } from "../../state/client-store.ts";
import type { BlockEntity } from "../../state/entities.ts";
import { joinBlocks } from "../transcript/failure.ts";
import { fill } from "../../text/template.ts";

/** One request of the conversation, with how much work its reply did. */
export interface Turn {
  /** The user message's ID: what the transcript scrolls to. */
  readonly id: string;
  /** The first line of the request, cut to the preview length. */
  readonly title: string;
  readonly tools: number;
  /** The Markdown headings of its reply, in order. */
  readonly headings: readonly Heading[];
}

/** A heading of a reply: jumping to it shows the reply's message. */
export interface Heading {
  /** The reply message's ID. */
  readonly id: string;
  /** `#` count, 1 to 6. */
  readonly level: number;
  readonly title: string;
}

const NONE: readonly Turn[] = [];
const NO_HEADINGS: readonly Omit<Heading, "id">[] = [];
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u;
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;

// A streaming reply replaces only its own block, so each block's headings are found once per text.
const parsed = new WeakMap<BlockEntity, readonly Omit<Heading, "id">[]>();

/** The ATX headings of a text block, outside fenced code. */
function headingsOf(block: BlockEntity): readonly Omit<Heading, "id">[] {
  const known = parsed.get(block);
  if (known !== undefined) return known;
  const found: Omit<Heading, "id">[] = [];
  let fence: string | undefined;
  for (const line of block.text.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    if (mark !== undefined) {
      if (fence === undefined) fence = mark;
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    const match = HEADING.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined)
      found.push({ level: match[1].length, title: match[2] });
  }
  const result = found.length === 0 ? NO_HEADINGS : found;
  parsed.set(block, result);
  return result;
}

const firstLine = (text: string): string =>
  text
    .split("\n")
    .find((line) => line.trim() !== "")
    ?.trim() ?? "";

let cached:
  | {
      ids: readonly string[];
      messages: unknown;
      blocks: unknown;
      config: OutlineConfig;
      turns: readonly Turn[];
    }
  | undefined;

/**
 * The active session's turns, oldest first: each user message, and the tool calls and reply headings up to the next.
 * Recomputed when messages or blocks change; only a changed block is searched for headings again.
 */
export function selectTurns(state: ClientState, config: OutlineConfig): readonly Turn[] {
  const ids = state.entities.sessions[state.activeSessionId ?? ""]?.messageIds;
  if (ids === undefined) return NONE;
  const { messages, blocks } = state.entities;
  if (
    cached?.ids === ids &&
    cached.messages === messages &&
    cached.blocks === blocks &&
    cached.config === config
  ) {
    return cached.turns;
  }
  const turns = compute(state, ids, config);
  cached = { ids, messages, blocks, config, turns };
  return turns;
}

function compute(
  state: ClientState,
  ids: readonly string[],
  config: OutlineConfig,
): readonly Turn[] {
  const turns: { id: string; title: string; tools: number; headings: Heading[] }[] = [];
  for (const id of ids) {
    const message = state.entities.messages[id];
    if (message?.role === "user") {
      const line = firstLine(joinBlocks(state, id));
      const title =
        line.length > config.previewChars
          ? `${line.slice(0, config.previewChars - 1)}\u2026`
          : line;
      turns.push({ id, title: title === "" ? config.untitled : title, tools: 0, headings: [] });
    } else if (message !== undefined && turns.length > 0) {
      const last = turns[turns.length - 1];
      if (last === undefined) continue;
      last.tools += message.toolCallIds.length;
      for (const blockId of message.blockIds) {
        const block = state.entities.blocks[blockId];
        if (block?.kind !== "text") continue;
        for (const heading of headingsOf(block)) last.headings.push({ id, ...heading });
      }
    }
  }
  return turns.length === 0 ? NONE : turns;
}

export const sameTurns = (a: readonly Turn[], b: readonly Turn[]): boolean =>
  a === b ||
  (a.length === b.length &&
    a.every((turn, at) => {
      const other = b[at];
      return (
        other?.id === turn.id &&
        other.title === turn.title &&
        other.tools === turn.tools &&
        other.headings.length === turn.headings.length &&
        other.headings.every((heading, n) => {
          const mine = turn.headings[n];
          return (
            mine?.id === heading.id && mine.title === heading.title && mine.level === heading.level
          );
        })
      );
    }));

/** "3 tools", "1 tool", or nothing for a turn that used none. */
export const toolsText = (turn: Turn, config: OutlineConfig): string =>
  turn.tools === 0
    ? ""
    : turn.tools === 1
      ? config.toolLabel
      : fill(config.toolsLabel, { n: turn.tools });
