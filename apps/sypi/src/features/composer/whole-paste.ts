import { useEffect, type RefObject } from "react";
import type { DirectHandle, DirectPasteEvent } from "@synthryn/sytui";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { fitsField } from "./field-limit.ts";

interface Selection {
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

/** The selection each client's message box last had, with the draft it was in. */
const selections = new WeakMap<ClientStore, { draft: string; start: number; end: number }>();

/** Each client's message box, for the menu that acts on it. */
const fields = new WeakMap<ClientStore, RefObject<DirectHandle | null>>();

/** Selects all of the message box's text. */
export const selectAllIn = (client: ClientStore): void => fields.get(client)?.current?.select();

/** The ends of the selection in `draft`, in order; undefined when the draft was replaced since. */
function rangeIn(client: ClientStore, draft: string): readonly [number, number] | undefined {
  const at = selections.get(client);
  if (at?.draft !== draft) return undefined;
  return [Math.min(at.start, at.end), Math.max(at.start, at.end)];
}

/** The selected part of `draft` and the draft without it; undefined while nothing is selected. */
export function selectionIn(
  client: ClientStore,
  draft: string,
): { readonly text: string; readonly rest: string } | undefined {
  const range = rangeIn(client, draft);
  if (range === undefined || range[0] === range[1]) return undefined;
  const [start, end] = range;
  return { text: draft.slice(start, end), rest: draft.slice(0, start) + draft.slice(end) };
}

/** `text` put where the caret is, over what is selected; at the end when the draft was replaced since. */
export function pastedInto(client: ClientStore, draft: string, text: string): string {
  const [start, end] = rangeIn(client, draft) ?? [draft.length, draft.length];
  return draft.slice(0, start) + text + draft.slice(end);
}

/** The message box's selection, and its pastes: one the field cannot hold goes to `place` whole. */
export function useWholePaste(view: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly place: (value: string, inserted: string) => void;
  readonly field: RefObject<DirectHandle | null>;
}) {
  const { client, sessionId, place, field } = view;
  useEffect(() => {
    fields.set(client, field);
    return () => void fields.delete(client);
  }, [client, field]);

  return {
    /** Remembers the selection with the draft it is in: a replaced draft has its caret at the end. */
    selected(event: Selection): void {
      selections.set(client, {
        draft: selectDraft(client.get(), sessionId),
        start: event.selectionStart,
        end: event.selectionEnd,
      });
    },
    onPaste(event: DirectPasteEvent): void {
      const value = pastedInto(client, selectDraft(client.get(), sessionId), event.text);
      if (fitsField(value)) return;
      event.preventDefault();
      place(value, event.text);
    },
  };
}
