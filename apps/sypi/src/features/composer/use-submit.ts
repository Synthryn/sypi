import { useRef } from "react";
import { selectDraft } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";

/** The session the composer acts on now: a render that outlived a session switch belongs to the one shown. */
export const shownSession = (client: ClientStore, sessionId: string): string =>
  client.get().activeSessionId ?? sessionId;

/**
 * One submit at a time, never losing an Enter: a command held until the runtime is ready must not
 * run twice on a repeated Enter, but a different text typed and entered meanwhile waits its turn
 * and is then sent from the session the user ended up in. Text typed while a command that switched
 * session was pending moves to the one now shown from every session shown meanwhile, not only the
 * first: the starting session can attach in between, and what was typed there must not stay behind.
 */
export function useSubmit(
  client: ClientStore,
  sessionId: string,
  submitNow: () => Promise<void>,
): () => Promise<void> {
  const flight = useRef<{ text: string; waiting: number } | undefined>(undefined);
  return async () => {
    const draftNow = (): string => selectDraft(client.get(), shownSession(client, sessionId));
    if (flight.current !== undefined) {
      const draft = draftNow();
      // The draft still holding the in-flight text is the same Enter again (a message keeps its text
      // until it is sent, so words added to it are not a new message); an emptied one has nothing to send.
      const { text } = flight.current;
      if (draft !== "" && (text === "" || !draft.startsWith(text))) flight.current.waiting += 1;
      return;
    }
    const current = { text: draftNow(), waiting: 0 };
    flight.current = current;
    const shown = new Set([shownSession(client, sessionId)]);
    const unwatch = client.subscribe(() => shown.add(shownSession(client, sessionId)));
    try {
      for (let more = true; more; more = current.waiting-- > 0) {
        await submitNow();
        const to = shownSession(client, sessionId);
        let moved = "";
        for (const left of shown) {
          const stranded = selectDraft(client.get(), left);
          if (left === to || stranded === "" || stranded === current.text) continue;
          moved += stranded;
          client.setDraft(left, "");
        }
        if (moved !== "") client.setDraft(to, moved + selectDraft(client.get(), to));
        shown.clear();
        shown.add(to);
        current.text = draftNow();
      }
    } finally {
      unwatch();
      flight.current = undefined;
    }
  };
}
