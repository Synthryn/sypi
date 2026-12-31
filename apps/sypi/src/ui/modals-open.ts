import { useEffect, useState } from "react";
import { type DirectHandle, useFocusManager } from "@synthryn/sytui";
import type { ActionRegistry } from "../actions/registry.ts";
import { createStore } from "../state/create-store.ts";
import { useStore } from "../state/store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/** True while a quiet search sheet (the command palette) is open: a card that was already waiting stays under it. */
export const paletteOpen = createStore(false);

/** How many things that are no sheet lie over the page: the intro, the tour, an open menu. */
const veils = createStore(0);

/** Counts the calling component as lying over the page while `over`. */
export function useVeil(over = true): void {
  useEffect(() => {
    if (!over) return;
    veils.set((count) => count + 1);
    return () => veils.set((count) => count - 1);
  }, [over]);
}

/** How many menus and the like are open that lie over an open sheet too. */
const menus = createStore(0);

/** {@link useVeil} for a menu or box that opens over everything: put it inside, where it is drawn only while open. */
export function Veil(): null {
  useVeil();
  useEffect(() => {
    menus.set((count) => count + 1);
    return () => menus.set((count) => count - 1);
  }, []);
  return null;
}

/** Whether a sheet or a veil lies over the page; for a card `floating` above the sheets, whether a menu does. */
export function useOverPage(floating: boolean): boolean {
  const sheet = useStore(modalsOpen, (count) => count > 0);
  const veil = useStore(veils, (count) => count > 0);
  const menu = useStore(menus, (count) => count > 0);
  return floating ? menu : sheet || veil;
}

let escaping = false;

/** How long after an Escape the first repeat of the held key can come, and each later one after that. */
const FIRST_REPEAT_MS = 700;
const REPEAT_MS = 150;
let heldUntil = 0;

/** Notes that an Escape closed something: while the key stays down it must not go on to what lay behind it. */
export function escapeTaken(): void {
  heldUntil = Date.now() + FIRST_REPEAT_MS;
}

/**
 * Notes an Escape: with a sheet open it is the sheet's, which is gone before the app's key bindings
 * read the same press. True when the key is only still held down after it closed something: the
 * caller drops it, or it would stop the run. (Many terminals send a held key as separate presses.)
 */
export function noteEscape(): boolean {
  if (modalsOpen.get() > 0) {
    escapeTaken();
    escaping = true;
    setTimeout(() => void (escaping = false), 0);
    return false;
  }
  if (Date.now() >= heldUntil) return false;
  heldUntil = Date.now() + REPEAT_MS;
  return true;
}

/** Whether a sheet has the keys, so that they do nothing to the page behind it. The palette runs what is chosen in it. */
export const sheetTakesKeys = (): boolean =>
  escaping || (modalsOpen.get() > 0 && !paletteOpen.get());

/** How many open sheets keep the window to themselves (the question before quitting): a waiting card stays under them. */
export const sheetsAlone = createStore(0);

/** Counts the calling sheet in {@link sheetsAlone} while `alone`; call it before `useModalOpen`, so a card never shows for a frame. */
export function useAlone(alone: boolean): void {
  useEffect(() => {
    if (!alone) return;
    sheetsAlone.set((count) => count + 1);
    return () => sheetsAlone.set((count) => count - 1);
  }, [alone]);
}

/** The open sheets that can hold a waiting card, the newest last. */
const sheets = createStore<readonly symbol[]>([]);

/** Whether the calling sheet opened last: the waiting card is drawn in that one. */
export function useTopSheet(): boolean {
  const [own] = useState(() => Symbol("sheet"));
  useEffect(() => {
    sheets.set((open) => [...open, own]);
    return () => sheets.set((open) => open.filter((sheet) => sheet !== own));
  }, [own]);
  return useStore(sheets, (open) => open.at(-1) === own);
}

/** True while a waiting card (an approval) has the foot of the open sheet: a press on it is not a press on the sheet's scrim, so the sheet stays open. */
export const aboveSheets = createStore(false);

/** Holds {@link aboveSheets} true while `raised`. */
export function useRaised(raised: boolean): void {
  useEffect(() => {
    if (!raised) return;
    aboveSheets.set(true);
    return () => aboveSheets.set(false);
  }, [raised]);
}

/** Puts the keys back inside the open sheet; set by the sheet on top (for a card that floated above it and closed). */
export const sheetRefocus: { current: (() => void) | null } = { current: null };

// Module-wide, not per sheet: crossing the narrow/wide breakpoint remounts the open sheet, and a
// sheet that replaces another keeps the first one's opener.
let opener: DirectHandle | null = null;

/** Element id of the composer's field: the keys go there when a sheet opened with nothing focused closes. */
export const COMPOSER_FIELD_ID = "composer-field";

/**
 * Counts the calling sheet as open while it is mounted, and puts focus back on the control that
 * opened the first open sheet when the last one closes (a keyboard user stays in their pane). A
 * resize while the sheet is open can rebuild that control; then the keys go to the composer.
 *
 * Returns the `invokerId` for the sheet's `ModalOverlay`. The terminal moves focus as Escape closes
 * a modal, before this hook's restore runs; a sheet opened with nothing focused would leave keys
 * typed in between with no target, so it names the composer's field as the one to return to.
 */
export function useModalOpen(actions: ActionRegistry): string | undefined {
  const focus = useFocusManager();
  // Before the sheet's own autofocus runs, so this is still the opener.
  if (modalsOpen.get() === 0 && opener === null) opener = focus.getFocused() ?? null;
  const [invoker] = useState(() =>
    modalsOpen.get() === 0 && opener === null ? COMPOSER_FIELD_ID : undefined,
  );
  useEffect(() => {
    modalsOpen.set((count) => count + 1);
    return () => {
      modalsOpen.set((count) => count - 1);
      // After the commit: a sheet that replaces this one has opened by then and keeps its own focus.
      setTimeout(() => {
        if (modalsOpen.get() !== 0) return;
        const target = opener;
        opener = null;
        if (target !== null && target.getRect() !== null) target.focus();
        // A handle rebuilt by a resize can still report a rect yet no longer take focus.
        if (target !== null && focus.getFocused()?.id === target.id) return;
        if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
      }, 0);
    };
  }, [actions, focus]);
  return invoker;
}
