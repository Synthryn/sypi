import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import { grown, type trackRounds } from "./rounds.ts";

/** What a running turn has shown so far; either text may be absent. */
export interface LiveTurn {
  readonly sessionId: string;
  readonly submissionId: string;
  readonly user?: string;
  readonly assistant?: string;
}

/** Draws a running turn's own text from its progress, ahead of the saved rows. */
export function liveTurns(
  client: ClientStore,
  rounds: ReturnType<typeof trackRounds>,
  /** Blocks drawn from a running turn's progress: the saved entry later replaces them whole. */
  liveBlocks: Set<string>,
  /** Replies a running turn started: saved rows of that turn belong ahead of them. */
  liveReplies: Set<string>,
) {
  /** Draws `turn`; without `isRead`, a reply that would start over is left as it is, and that is `false`. */
  const draw = (turn: LiveTurn, isRead: boolean): boolean => {
    const entities = client.pending();
    const { sessionId, submissionId } = turn;
    let seq = entities.sessions[sessionId]?.cursor ?? 0;
    const out: UiEvent[] = [];
    for (const [messageId, role, text] of [
      [`user-${submissionId}`, "user", turn.user],
      [`assistant-${submissionId}`, "assistant", turn.assistant],
    ] as const) {
      const blockId = `${messageId}:text`;
      const shown = entities.blocks[blockId]?.text ?? "";
      if (text === undefined || text === shown) continue;
      if (role === "assistant") {
        // A saved reply stands, and progress can be behind what the rows have brought.
        if (shown !== "" && !liveBlocks.has(blockId)) continue;
        if (rounds.isLate(messageId, text)) continue;
        if (shown !== "" && grown(text, shown) !== undefined) continue;
      }
      const more = grown(shown, text);
      if (more === undefined && role === "user") continue;
      if (more === undefined && !isRead) return false;
      if (entities.messages[messageId] === undefined) {
        out.push({ type: "message.started", messageId, role, sessionId, seq: ++seq });
      }
      out.push({
        type: "block.delta",
        messageId,
        blockId,
        kind: "text",
        // Other words are the next round's: the call before them was refused, which no event tells.
        ...(more === undefined ? { text, replace: true } : { text: more }),
        sessionId,
        seq: ++seq,
      });
      liveBlocks.add(blockId);
      if (role === "assistant") liveReplies.add(messageId);
    }
    if (out.length > 0) client.push(...out);
    return true;
  };
  return {
    live: (turn: LiveTurn): void => void draw(turn, true),
    /**
     * A `runtime.session.progress` notification: the reply so far of a running turn. `false`, with
     * nothing drawn, when it starts another round while the text shown has no row of its own yet:
     * read the rows, then pass it again with `isRead`.
     */
    progress(params: unknown, isRead = false): boolean {
      const { identity, submissionId, text } = (params ?? {}) as Record<string, unknown>;
      const sessionId = (identity as { sessionId?: unknown } | undefined)?.sessionId;
      if (
        typeof sessionId === "string" &&
        typeof submissionId === "string" &&
        typeof text === "string"
      ) {
        return draw({ sessionId, submissionId, assistant: text }, isRead);
      }
      return true;
    },
  };
}

/** The part of `next` after `previous`; empty when `next` is not a continuation of it. */
export function appended(previous: string, next: string): string {
  return next.length > previous.length && next.startsWith(previous)
    ? next.slice(previous.length)
    : "";
}
