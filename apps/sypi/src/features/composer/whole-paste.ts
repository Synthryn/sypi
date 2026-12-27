import { useRef } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";

/** The most text SyTUI's field holds, in bytes of UTF-8; it keeps only the beginning of a longer paste. */
const FIELD_BYTES = 16_384;
/** A cut falls on a whole character, so a cut field may end up to three bytes short. */
const CUT_SLACK = 3;

export const fitsField = (text: string): boolean => Buffer.byteLength(text) <= FIELD_BYTES;

interface Selection {
  readonly cursor: number;
  readonly selectionStart: number;
  readonly selectionEnd: number;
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
  const selection = useRef({ draft: "", start: 0, end: 0 });

  return {
    /** Remembers the selection with the draft it is in: a replaced draft has its caret at the end. */
    selected(event: Selection): void {
      selection.current = {
        draft: selectDraft(client.get(), sessionId),
        start: event.selectionStart,
        end: event.selectionEnd,
      };
    },
    /** Spread on the field: the published types do not list `onPaste` there yet. */
    fieldProps: {
      onPaste(event: { readonly text: string }): void {
        // The published alpha has no `preventDefault` here, and never calls this for a field.
        if (!("preventDefault" in event) || typeof event.preventDefault !== "function") return;
        offered.current = true;
        const draft = selectDraft(client.get(), sessionId);
        const at = selection.current;
        const known = at.draft === draft;
        const start = known ? Math.min(at.start, at.end) : draft.length;
        const end = known ? Math.max(at.start, at.end) : draft.length;
        const value = draft.slice(0, start) + event.text + draft.slice(end);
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
