import { useRef } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { FIELD_BYTES, fitsField } from "./field-limit.ts";

/** A cut falls on a whole character, so a cut field may end up to three bytes short. */
const CUT_SLACK = 3;

interface Selection {
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

/** The selection each client's message box last had, with the draft it was in. */
const selections = new WeakMap<ClientStore, { draft: string; start: number; end: number }>();

/** `text` put where the caret is, over what is selected; at the end when the draft was replaced since. */
export function pastedInto(client: ClientStore, draft: string, text: string): string {
  const at = selections.get(client);
  if (at?.draft !== draft) return draft + text;
  const start = Math.min(at.start, at.end);
  return draft.slice(0, start) + text + draft.slice(Math.max(at.start, at.end));
}

/**
 * Pastes the field cannot hold. A SyTUI that offers the whole paste first hands it to `place`
 * uncut; one that does not has already cut it, which `cut` recognises from a field left full.
 */
export function useWholePaste(view: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly place: (value: string, inserted: string) => void;
}) {
  const { client, sessionId, place } = view;
  const offered = useRef(false);

  return {
    /** Remembers the selection with the draft it is in: a replaced draft has its caret at the end. */
    selected(event: Selection): void {
      selections.set(client, {
        draft: selectDraft(client.get(), sessionId),
        start: event.selectionStart,
        end: event.selectionEnd,
      });
    },
    /** Spread on the field: the published types do not list `onPaste` there yet. */
    fieldProps: {
      onPaste(event: { readonly text: string }): void {
        // The published alpha has no `preventDefault` here, and never calls this for a field.
        if (!("preventDefault" in event) || typeof event.preventDefault !== "function") return;
        offered.current = true;
        const value = pastedInto(client, selectDraft(client.get(), sessionId), event.text);
        if (fitsField(value)) return;
        event.preventDefault();
        place(value, event.text);
      },
    },
    /** Whether the paste that made the field `value` lost its end on the way in. */
    cut: (value: string, inserted: string): boolean =>
      !offered.current &&
      inserted.length > 1 &&
      Buffer.byteLength(value) >= FIELD_BYTES - CUT_SLACK,
  };
}
