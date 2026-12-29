import { useEffect, useRef, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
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

/** Each client's message box, for the menu that acts on it. */
const fields = new WeakMap<ClientStore, RefObject<DirectHandle | null>>();

/** Selects all of the message box's text; undefined where the field cannot (the published SyTUI). */
export function selectAllIn(client: ClientStore): (() => void) | undefined {
  const field = fields.get(client)?.current as
    | (DirectHandle & { select?(): void })
    | null
    | undefined;
  return typeof field?.select === "function" ? () => field.select?.() : undefined;
}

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

/**
 * Pastes the field cannot hold. A SyTUI that offers the whole paste first hands it to `place`
 * uncut; one that does not has already cut it, which `cut` recognises from a field left full.
 */
export function useWholePaste(view: {
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly place: (value: string, inserted: string) => void;
  readonly field: RefObject<DirectHandle | null>;
}) {
  const { client, sessionId, place, field } = view;
  const offered = useRef(false);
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
