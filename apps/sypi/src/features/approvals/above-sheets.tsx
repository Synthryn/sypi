import type { ActionRegistry } from "../../actions/registry.ts";
import type { ApprovalChoice } from "../../runtime/control.ts";
import { matchesChord } from "../composer/model.ts";
import { APPROVAL_ACTIONS, type Approvals } from "./model.ts";
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { useStore } from "../../state/store.ts";
import { Dialog, Modal, ModalOverlay, TextArea, type DirectHandle } from "@synthryn/sytui";
import { modalsOpen, paletteOpen, sheetRefocus } from "../../ui/modals-open.ts";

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

/** The chords of the card floating now: the shell reads them too, for when Escape or a sheet has the keys. */
export const floatingChords: {
  current: Parameters<typeof AboveSheets>[0]["onChord"] | null;
} = { current: null };

/**
 * Floats `children` at the bottom of the window above every open sheet. The page's key bindings
 * do not reach a modal, so `onChord` reads the keys pressed inside and says whether it took one.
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
  // A passive key catcher takes the focus first: the card's first button would answer on the Enter meant for the sheet.
  const catcher = useRef<DirectHandle>(null);
  useEffect(() => {
    floatingChords.current = onChord;
    return () => {
      floatingChords.current = null;
    };
  });
  useEffect(
    () => () => {
      // After the card's own focus restore: that one may point at the composer or at a control that is gone.
      setTimeout(() => {
        if (modalsOpen.get() > 0) sheetRefocus.current?.();
      }, 0);
    },
    [],
  );
  return (
    <ModalOverlay
      isOpen
      initialFocus={catcher}
      className={() => "w-full h-full flex flex-col justify-end"}
    >
      <Modal className={() => "w-full"}>
        <Dialog aria-label={label} className={() => "flex flex-col w-full"}>
          <div
            className="flex flex-col w-full"
            onKeyDown={(event) => {
              if (onChord(event)) event.preventDefault();
            }}
          >
            {children}
            <div style={{ width: "1rem", height: "1rem" }}>
              <TextArea
                data-testid="approval-sheet-keys"
                ref={catcher}
                className={() => "h-full w-full text-ink caret-canvas"}
                onKeyDown={(event) => {
                  // Typed letters and Enter must not pile up in it; chords bubble to the card.
                  if (event.key.length === 1 || event.key === "Enter") event.preventDefault();
                }}
              />
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * Whether the card floats above the open sheets. A command palette the person opens over a waiting
 * card keeps the keys (arrows, Enter): the card waits in the dock, where nothing unseen is answered.
 */
export function useOverSheet(id: string | undefined): boolean {
  const sheetOpen = useStore(modalsOpen, (count) => count > 0);
  const palette = useStore(paletteOpen, (value) => value);
  const [arrival, setArrival] = useState<{ id: string | undefined; underPalette: boolean }>();
  if (arrival?.id !== id) setArrival({ id, underPalette: paletteOpen.get() });
  return sheetOpen && !(palette && arrival?.underPalette === false);
}
