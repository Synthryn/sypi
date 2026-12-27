import type { HistoryControl, HistoryEntry } from "../../runtime/control.ts";
import type { ClientState } from "../../state/client-store.ts";
import { withHistory } from "../../state/history.ts";
import { transcriptText } from "../print-on-exit/transcript.ts";

const MISSING = "(earlier messages could not be read and are missing here)\n\n";

/**
 * The whole active conversation as plain text, saved messages the transcript has not loaded
 * included. When those cannot be read the text says so at its top. Empty without messages.
 */
export async function wholeConversation(
  state: ClientState,
  history: HistoryControl | undefined,
  pageSize: number,
): Promise<string> {
  const sessionId = state.activeSessionId;
  if (sessionId === undefined) return "";
  const owner = history?.owner();
  if (history === undefined || owner === undefined) return transcriptText(state, Infinity);
  const pages: (readonly HistoryEntry[])[] = [];
  let complete = true;
  try {
    let cursor: string | undefined;
    do {
      // Each page starts where the one before it ended.
      const page = await history.page(cursor, pageSize);
      if (history.owner() !== owner) throw new Error("the session changed");
      pages.push(page.entries);
      cursor = page.next ?? undefined;
    } while (cursor !== undefined);
  } catch {
    complete = false;
  }
  const entities = withHistory(state.entities, sessionId, pages.toReversed().flat());
  const text = transcriptText({ ...state, entities }, Infinity);
  return complete || text === "" ? text : MISSING + text;
}
