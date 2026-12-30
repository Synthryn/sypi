import type { ActionRegistry } from "../../actions/registry.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import { matchesChord } from "../composer/model.ts";
import { APPROVAL_ACTIONS, type Approvals } from "./model.ts";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { useStore } from "../../state/store.ts";
import { modalsOpen, paletteOpen, sheetRefocus, sheetsAlone } from "../../ui/modals-open.ts";

/** The chords that scroll the card; the page's key bindings do not reach it above a sheet. */
const SCROLL_ACTIONS = [
  "approval.scrollUp",
  "approval.scrollDown",
  "approval.pageUp",
  "approval.pageDown",
];

/** Runs the answer or scroll the pressed key is bound to; false when it is bound to neither. */
export function answerChord(
  event: { readonly key: string; readonly modifiers: readonly string[] },
  chords: ReadonlyMap<string, readonly string[]>,
  approvals: Approvals,
  actions: ActionRegistry,
): boolean {
  // Chords name the arrows `up`/`down`; the key event says `ArrowUp`.
  const pressed = { ...event, key: event.key.replace(/^arrow/iu, "") };
  const matches = (id: string): boolean =>
    chords.get(id)?.some((chord) => matchesChord(pressed, chord)) === true;
  const choice = (Object.keys(APPROVAL_ACTIONS) as ApprovalChoice[]).find((answer) =>
    matches(APPROVAL_ACTIONS[answer]),
  );
  if (choice !== undefined) void approvals.handlers[choice]();
  const scroll = SCROLL_ACTIONS.find(matches);
  if (scroll !== undefined) void actions.run(scroll);
  return choice !== undefined || scroll !== undefined;
}

/** The chords of the card a sheet holds now: the shell reads them first, whatever in the sheet has the keys. */
export const floatingChords: {
  current: Parameters<typeof AboveSheets>[0]["onChord"] | null;
} = { current: null };

/** Whether the focus is on the card a sheet holds, not on the sheet. */
export const cardFocus = { current: false };

/**
 * `children` at the foot of the open sheet. The sheet keeps the keys: the page's key bindings do not
 * reach a modal, so `onChord` reads the keys pressed anywhere and says whether it took one.
 */
export function AboveSheets({
  label,
  onChord,
  children,
}: {
  readonly label: string;
  readonly onChord: (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
  }) => boolean;
  readonly children: ReactNode;
}): ReactElement {
  useEffect(() => {
    floatingChords.current = onChord;
    return () => {
      floatingChords.current = null;
    };
  });
  useEffect(
    () => () => {
      cardFocus.current = false;
      // A press on the card took the focus from the sheet, and the pressed button is gone now.
      setTimeout(() => {
        if (modalsOpen.get() > 0) sheetRefocus.current?.();
      }, 0);
    },
    [],
  );
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-col w-full shrink-0"
      onFocusWithin={() => void (cardFocus.current = true)}
      onBlurWithin={() => void (cardFocus.current = false)}
    >
      {children}
    </div>
  );
}

/**
 * Whether the card belongs in the open sheet. A command palette the person opens over a waiting card
 * keeps the keys (arrows, Enter), and a sheet that stands alone (quitting) the whole window: the card
 * then waits in the dock, where nothing unseen is answered.
 */
export function useOverSheet(id: string | undefined, arrival: Approvals["arrival"]): boolean {
  const sheetOpen = useStore(modalsOpen, (count) => count > 0);
  const alone = useStore(sheetsAlone, (count) => count > 0);
  const palette = useStore(paletteOpen, (value) => value);
  if (arrival.current?.id !== id) arrival.current = { id, underPalette: paletteOpen.get() };
  return sheetOpen && !alone && !(palette && arrival.current?.underPalette === false);
}
