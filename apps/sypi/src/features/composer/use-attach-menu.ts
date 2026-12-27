import { useEffect, useState, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { liveSessionId } from "../../runtime/pending.ts";
import { selectDraft } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { modalsOpen } from "../../ui/modals-open.ts";
import type { PasteOutcome } from "../images/intake.ts";
import { ATTACH_OPTIONS, type AttachChoice } from "./attach-menu.tsx";
import { COMPOSER_PASTE_IMAGE } from "./use-paste-image.ts";

/**
 * The menu the + button opens. `key` handles the keys of the open menu (arrows, Enter, Esc) and
 * returns whether it took the key; `toggle` is the button.
 */
export function useAttachMenu(view: {
  readonly images: boolean;
  readonly actions: ActionRegistry;
  readonly input: RefObject<DirectHandle | null>;
  readonly client: ClientStore;
  readonly sessionId: string;
  readonly cursor: { current: number };
  readonly setDraft: (value: string) => void;
  readonly setNotice: (notice: string) => void;
}) {
  const { images, actions, input, client, sessionId, cursor, setDraft, setNotice } = view;
  const [at, setAt] = useState<number | undefined>(undefined);
  const sheet = useStore(modalsOpen, (count) => count > 0);
  useEffect(() => {
    if (sheet) setAt(undefined);
  }, [sheet]);
  const options = ATTACH_OPTIONS.filter((option) => option.id === "file" || images);

  const pick = (choice: AttachChoice): void => {
    setAt(undefined);
    input.current?.focus();
    if (choice === "paste-image") {
      void actions.run(COMPOSER_PASTE_IMAGE);
      return;
    }
    if (choice === "image") {
      setNotice("Paste or drop the path of an image file to attach it");
      return;
    }
    const current = selectDraft(client.get(), sessionId);
    const next = current === "" || /\s$/u.test(current) ? `${current}@` : `${current} @`;
    cursor.current = next.length;
    setDraft(next);
  };

  const key = (event: { readonly key: string; readonly modifiers: readonly string[] }): boolean => {
    if (at === undefined || event.modifiers.length > 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      setAt((at + step + options.length) % options.length);
      return true;
    }
    if (event.key === "Escape") {
      setAt(undefined);
      return true;
    }
    if (event.key !== "Enter") return false;
    pick(options[at]?.id ?? "file");
    return true;
  };

  return {
    open: at,
    options,
    pick,
    key,
    close: () => setAt(undefined),
    /** The pointer is over a row of the open menu: steer to it, as the arrows would. */
    hover: (index: number) => setAt((current) => (current === undefined ? current : index)),
    toggle: () => {
      setAt(at === undefined ? 0 : undefined);
      input.current?.focus();
    },
  };
}

/** A path dropped on the terminal arrives as a paste: strip it from the draft of the session it was pasted into when it became an attachment, and say why not otherwise. */
export function applyDropped(
  outcome: PasteOutcome,
  view: {
    readonly client: ClientStore;
    readonly sessionId: string;
    readonly cursor: { current: number };
    readonly setNotice: (notice: string) => void;
  },
): void {
  const { client, cursor, setNotice } = view;
  const sessionId = liveSessionId(client, outcome.session ?? view.sessionId);
  if (outcome.strip !== undefined) {
    const next = selectDraft(client.get(), sessionId).replace(
      outcome.strip,
      () => outcome.keep ?? "",
    );
    cursor.current = Math.min(cursor.current, next.length);
    client.setDraft(sessionId, next);
  }
  if (outcome.notice !== undefined) setNotice(outcome.notice);
}
