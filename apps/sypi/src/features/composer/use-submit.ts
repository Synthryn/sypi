import { useRef } from "react";
import { selectDraft } from "../../state/selectors.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { liveSessionId } from "../../runtime/pending.ts";
import type { Unanswered } from "../../runtime/unsent.ts";

/** The session the composer acts on now: a render that outlived a session switch belongs to the one shown. */
export const shownSession = (client: ClientStore, sessionId: string): string =>
  client.get().activeSessionId ?? sessionId;

/**
 * One submit at a time, never losing an Enter or a typed word. Each Enter takes its text out of the
 * composer at once, so what is typed next is a new message: entered while another is still going
 * out, it waits its turn and is then sent from the session the user ended up in. Only a resent
 * (edited) message keeps its text until it is sent. A refused message comes back to the composer,
 * followed by the ones that were waiting behind it. Text typed while a command that switched
 * session was pending moves to the one now shown from every session shown meanwhile, not only the
 * first: the starting session can attach in between, and what was typed there must not stay behind.
 */
export function useSubmit(deps: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly editing: boolean;
  readonly cursor: { current: number };
  readonly setDraft: (value: string, target?: string) => void;
  /** Sends `taken`, or the composer's text when nothing was taken. True: refused, give it back. */
  readonly submitNow: (taken: string | undefined) => Promise<boolean>;
  /** Keeps a message that waits its turn. */
  readonly holdWaiting: (draft: string) => Unanswered | undefined;
}): () => Promise<void> {
  const { client, sessionId, cursor } = deps;
  interface Entry {
    /** The text Enter took from the composer; undefined while the composer still holds it. */
    readonly taken: string | undefined;
    readonly from: string;
    readonly held?: Unanswered | undefined;
  }
  const flight = useRef<{ text: string; readonly waiting: Entry[] } | undefined>(undefined);
  return async () => {
    const draftNow = (): string => selectDraft(client.get(), shownSession(client, sessionId));
    const enter = (): Entry => {
      const from = shownSession(client, sessionId);
      const draft = selectDraft(client.get(), from);
      if (deps.editing || draft.trim() === "") return { taken: undefined, from };
      deps.setDraft("", from);
      cursor.current = 0;
      return { taken: draft, from };
    };
    if (flight.current !== undefined) {
      const draft = draftNow();
      // A draft still holding the in-flight text is the same Enter again; an empty one has nothing.
      const { text, waiting } = flight.current;
      if (draft !== "" && (text === "" || !draft.startsWith(text)))
        waiting.push({ ...enter(), held: deps.holdWaiting(draft) });
      return;
    }
    let entry: Entry | undefined = enter();
    const current = { text: draftNow(), waiting: [] as Entry[] };
    flight.current = current;
    const shown = new Set([entry.from, shownSession(client, sessionId)]);
    const unwatch = client.subscribe(() => shown.add(shownSession(client, sessionId)));
    try {
      while (entry !== undefined) {
        entry.held?.done(); // it is kept again as the one being sent
        const refused = await deps.submitNow(entry.taken);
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
        if (refused && entry.taken !== undefined) {
          // The client store, not `setDraft`: that would clear the reason just shown.
          const home = liveSessionId(client, entry.from);
          const back = [
            entry.taken,
            ...current.waiting.splice(0).map((waited) => {
              waited.held?.back();
              return waited.taken;
            }),
            selectDraft(client.get(), home),
          ]
            .filter(Boolean)
            .join("\n");
          client.setDraft(home, back);
          cursor.current = back.length;
        }
        entry = current.waiting.shift();
        current.text = entry?.taken === undefined ? draftNow() : "";
        if (entry !== undefined) shown.add(entry.from);
      }
    } finally {
      unwatch();
      flight.current = undefined;
    }
  };
}
