import type { ClientState } from "../../state/client-store.ts";
import { selectMessage, selectMessageIds } from "../../state/selectors.ts";
import { matchRank } from "../composer/match-rank.ts";
import { joinBlocks } from "../transcript/failure.ts";

/** One earlier prompt the search can offer. */
export interface Prompt {
  /** Unique among the results. */
  readonly key: string;
  readonly text: string;
  readonly sessionId: string;
  /** Found in a session that is not open: only a saved excerpt is known until it is chosen. */
  readonly saved: boolean;
  /** Where to read a saved prompt's full text. */
  readonly submissionId?: string;
  readonly sequence?: string;
}

/** The user messages the runtime named (`user-<id>`) in a session, oldest first, with their text. */
export function userMessages(
  state: ClientState,
  sessionId: string,
): { readonly id: string; readonly text: string }[] {
  const found: { id: string; text: string }[] = [];
  for (const id of selectMessageIds(state, sessionId)) {
    if (selectMessage(state, id)?.role !== "user" || !id.startsWith("user-")) continue;
    const text = joinBlocks(state, id).trim();
    if (text !== "") found.push({ id, text });
  }
  return found;
}

/** Prompts of the sessions the client holds, newest first within each; `current` comes first. */
export function loadedPrompts(
  state: ClientState,
  current: string,
  everySession: boolean,
): Prompt[] {
  const ids = everySession
    ? [current, ...Object.keys(state.entities.sessions).filter((id) => id !== current)]
    : [current];
  return ids.flatMap((sessionId) =>
    userMessages(state, sessionId)
      .toReversed()
      .map(({ id, text }) => ({ key: id, text, sessionId, saved: false })),
  );
}

/**
 * The prompts matching `query`, best match first and otherwise in the order given; a prompt typed
 * twice is listed once. Every word of the query must match somewhere in the prompt (a gap-tolerant
 * match), so word order does not matter.
 */
export function rankPrompts(prompts: readonly Prompt[], query: string, limit: number): Prompt[] {
  const words = query
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
  const seen = new Set<string>();
  const ranked: { prompt: Prompt; rank: number; order: number }[] = [];
  prompts.forEach((prompt, order) => {
    const text = prompt.text.replace(/\s+/gu, " ").trim();
    if (seen.has(text)) return;
    let rank = 0;
    for (const word of words) {
      const one = matchRank(text, word, "fuzzy");
      if (one === undefined) return;
      rank += one;
    }
    seen.add(text);
    ranked.push({ prompt, rank, order });
  });
  return ranked
    .toSorted((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, limit)
    .map((entry) => entry.prompt);
}

/** The message a fork must end at to leave `messageId` out: the nearest finished one before it. */
export function messageBefore(
  state: ClientState,
  sessionId: string,
  messageId: string,
): string | undefined {
  const ids = selectMessageIds(state, sessionId);
  return ids.slice(0, ids.indexOf(messageId)).findLast((id) => {
    const message = selectMessage(state, id);
    return (
      message !== undefined &&
      message.failure === undefined &&
      (id.startsWith("user-") || id.startsWith("assistant-"))
    );
  });
}

/** The number of a user message among its session's user messages, from 1; 0 when it is not one. */
export function messageNumber(state: ClientState, sessionId: string, messageId: string): number {
  return userMessages(state, sessionId).findIndex((message) => message.id === messageId) + 1;
}

/** `enter` as a person reads it on a key: `Enter`, `Esc`, `Ctrl+R`. */
export function keyName(chord: string): string {
  return chord
    .split("+")
    .map((part) => (part === "escape" ? "Esc" : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("+");
}
