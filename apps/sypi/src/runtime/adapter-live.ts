import type { ClientStore } from "../state/client-store.ts";
import type { UiEvent } from "../state/events.ts";
import type { trackRounds } from "./rounds.ts";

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
  const live = (turn: LiveTurn): void => {
    const entities = client.pending();
    const { sessionId, submissionId } = turn;
    let seq = entities.sessions[sessionId]?.cursor ?? 0;
    const out: UiEvent[] = [];
    for (const [messageId, role, text] of [
      [`user-${submissionId}`, "user", turn.user],
      [`assistant-${submissionId}`, "assistant", turn.assistant],
    ] as const) {
      if (text === undefined || (role === "assistant" && rounds.isLate(messageId, text))) continue;
      const blockId = `${messageId}:text`;
      const delta = appended(entities.blocks[blockId]?.text ?? "", text);
      if (delta === "") continue;
      if (entities.messages[messageId] === undefined) {
        out.push({ type: "message.started", messageId, role, sessionId, seq: ++seq });
      }
      out.push({
        type: "block.delta",
        messageId,
        blockId,
        kind: "text",
        text: delta,
        sessionId,
        seq: ++seq,
      });
      liveBlocks.add(blockId);
      if (role === "assistant") liveReplies.add(messageId);
    }
    if (out.length > 0) client.push(...out);
  };
  return {
    live,
    /** A `runtime.session.progress` notification: the reply so far of a running turn. */
    progress(params: unknown): void {
      const { identity, submissionId, text } = (params ?? {}) as Record<string, unknown>;
      const sessionId = (identity as { sessionId?: unknown } | undefined)?.sessionId;
      if (
        typeof sessionId === "string" &&
        typeof submissionId === "string" &&
        typeof text === "string"
      ) {
        live({ sessionId, submissionId, assistant: text });
      }
    },
  };
}

/** The part of `next` after `previous`; empty when `next` is not a continuation of it. */
export function appended(previous: string, next: string): string {
  return next.length > previous.length && next.startsWith(previous)
    ? next.slice(previous.length)
    : "";
}
