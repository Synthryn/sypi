import { testIdKey } from "../ui/test-id.ts";
import { useCallback, useEffect, useRef, type ReactElement, type ReactNode, type Ref } from "react";
import {
  Dialog,
  Modal,
  ModalOverlay,
  useFocusManagerRef,
  useRenderContext,
  type DirectHandle,
} from "@synthryn/sytui";
import { ScrollBox, SheetCovered } from "../ui/grant-text.tsx";
import { SheetFrame } from "../ui/sheet.tsx";
import { Contained } from "../ui/contained.tsx";
import { OnCardProvider } from "../ui/ground.ts";
import { frame as framed } from "../ui/surfaces.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { sheetCardRows } from "../shell/shell-classes.ts";
import { dockAir, useMetrics } from "../ui/metrics.ts";
import {
  aboveSheets,
  paletteOpen,
  sheetRefocus,
  useAlone,
  useModalOpen,
  useTopSheet,
} from "../ui/modals-open.ts";
import { SheetCard } from "./sheet-card.tsx";
import { useStore } from "../state/store.ts";
import type { KeyPress } from "../ui/field-keys.ts";

/** The part of a key press a sheet's handler reads. */
export interface SheetKeyEvent extends KeyPress {
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

export function useFullscreen(): boolean {
  const { config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  return columns < config.responsive.narrowColumns;
}

/**
 * Every dialog of the app: the kit's sheet frame (title, close icon, scrolling content, footer)
 * inside a modal over a scrim. On a phone or narrow window it is fullscreen (full width and
 * height, no bottom sheets); elsewhere it is a centred card `width` cells wide. Esc,
 * the close icon and a press on the scrim call `onClose`.
 */
export function ModalSheet({
  label,
  title,
  onClose,
  width,
  height,
  footer,
  scrollRef,
  closeTestId,
  testId,
  pinned,
  onKeyDown,
  fit = false,
  spotlight,
  alone = false,
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  readonly onClose: () => void;
  /** Columns of the card on a window that has room, capped to the window. */
  readonly width: number;
  /** Optional fixed body height in terminal rows on desktop (clamped to the viewport), so search/async modals keep one stable size across loading, empty and filtered states. */
  readonly height?: number;
  readonly footer?: ReactNode;
  /** The scrolling content box, for a view that pages it from a search field. */
  readonly scrollRef?: Ref<DirectHandle>;
  /** Test id of the close icon when another sheet may be open beneath (default `modal-close`). */
  readonly closeTestId?: string;
  /** Test id of the dialog itself (default `modal-<label>`). */
  readonly testId?: string;
  /** Keys pressed anywhere in the modal, e.g. to page the content while a button has focus. */
  readonly onKeyDown?: (event: SheetKeyEvent) => void;
  /** Held under the title while the body scrolls: a search field. */
  readonly pinned?: ReactNode;
  /** A short dialog that holds its content: on a narrow window it stays a card (the window's width, the content's height) instead of filling the screen. */
  readonly fit?: boolean;
  /** A quiet card near the top (the command palette), `top` rows down. The kit paints the one backdrop; no second scrim goes over it. */
  readonly spotlight?: { readonly top: number };
  /** The sheet comes before a waiting approval (quitting): the card stays under it, out of reach, until it closes. */
  readonly alone?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  const { columns, rows } = useRenderContext().viewport;
  const { actions, config } = useEnvironment();
  const fullscreen = useFullscreen() && !fit;
  // Ahead of the open count, so a waiting card never floats for a frame over the palette.
  const quiet = spotlight !== undefined;
  useEffect(() => {
    if (!quiet) return;
    paletteOpen.set(true);
    return () => paletteOpen.set(false);
  }, [quiet]);
  useAlone(alone);
  const invokerId = useModalOpen(actions);
  const root = useRef<DirectHandle>(null);
  const manager = useFocusManagerRef(root);
  // Where the keys were inside the sheet, to put them back after a card above it closes.
  const lastFocused = useRef<DirectHandle | null>(null);
  useEffect(() => {
    const refocus = (): void => {
      const last = lastFocused.current;
      if (last?.getRect()) last.focus();
      else manager.focusFirst();
    };
    sheetRefocus.current = refocus;
    return () => {
      if (sheetRefocus.current === refocus) sheetRefocus.current = null;
    };
  }, [manager]);
  // A waiting card has the foot of the window: this sheet shrinks above it, so neither hides the other.
  const top = useTopSheet();
  const shared = useStore(aboveSheets, (value) => value) && top;
  const room = shared
    ? rows - Math.min(config.layout.dockMaxRows, sheetCardRows(rows)) - dockAir(rows)
    : rows;
  const fixedBodyHeight =
    !fullscreen && height !== undefined ? Math.max(4, Math.min(height, room - 6)) : undefined;
  // With a fixed height this box scrolls, not the frame's: it is the one a search field pages.
  const fixedHandle = useRef<DirectHandle | null>(null);
  const fixedBox = useCallback(
    (node: DirectHandle | null) => {
      fixedHandle.current = node;
      if (typeof scrollRef === "function") scrollRef(node);
      else if (scrollRef) scrollRef.current = node;
    },
    [scrollRef],
  );
  // What bleeds to the sheet's edges (rows, the palette's footer rule) has to fit the box.
  const [out, side] =
    useMetrics().page === 2 ? ["-mx-col-2", "px-col-2"] : ["-mx-col-1", "px-col-1"];
  const body = (
    <Contained what={label} onClose={onClose}>
      <SheetCovered.Provider value={!top}>{children}</SheetCovered.Provider>
    </Contained>
  );
  const frame = (
    <SheetFrame
      title={title}
      onClose={onClose}
      fullscreen={fullscreen}
      quiet={quiet}
      onScroll={scrolled}
      {...(pinned === undefined ? {} : { pinned })}
      {...(scrollRef === undefined || fixedBodyHeight !== undefined ? {} : { scrollRef })}
      {...(closeTestId === undefined ? {} : { closeTestId })}
      {...(footer === undefined ? {} : { footer })}
    >
      {fixedBodyHeight === undefined ? (
        body
      ) : (
        // A box that scrolls clips at its edge: it takes the sheet's side padding into its own.
        <div
          ref={fixedBox}
          onScroll={() => scrolled(fixedHandle.current)}
          className={`flex flex-col min-h-0 overflow-y-auto ${out}`}
          style={{ height: `${fixedBodyHeight}rem` }}
        >
          <div className={`flex flex-col shrink-0 ${side}`}>
            <ScrollBox.Provider value={fixedHandle}>{body}</ScrollBox.Provider>
          </div>
        </div>
      )}
    </SheetFrame>
  );
  const keyed = (
    <div
      className="flex flex-col flex-1 min-h-0 max-h-full"
      onFocusWithin={(event) => void (lastFocused.current = event.target)}
      {...(onKeyDown === undefined ? {} : { onKeyDown })}
    >
      {frame}
    </div>
  );
  return (
    <ModalOverlay
      isOpen
      ref={root}
      {...(invokerId === undefined ? {} : { invokerId })}
      // A press on the card is outside the sheet, and must not close it.
      isDismissable={!shared}
      onOpenChange={(next) => !next && onClose()}
      className={() =>
        `w-full h-full flex flex-col items-center ${shared ? "justify-between" : spotlight === undefined ? "justify-center" : "justify-start"} ${fullscreen ? "bg-canvas" : shared ? "pt-row-1" : "px-2 py-row-1"}`
      }
      {...(spotlight === undefined || fullscreen || shared
        ? {}
        : { style: { paddingTop: `${spotlight.top}rem` } })}
    >
      <Modal
        className={() =>
          `${fullscreen ? "w-full h-full" : "max-h-full"} ${shared ? "min-h-0 shrink" : ""}`
        }
      >
        <Dialog
          aria-label={label}
          data-testid={testId ?? `modal-${testIdKey(label)}`}
          className={() => `flex flex-col ${fullscreen ? `w-modal-full h-full` : "max-h-full"}`}
          {...(fullscreen ? {} : { style: { width: `${Math.min(width, columns - 2)}ch` } })}
        >
          {/* No rise-in: a dialog must already be where it stays, or a click or a measure just after it opens lands a row off. */}
          {/* One element in both shapes: a resize that rebuilt the content would also rebuild a sheet opened inside it. */}
          <div
            // The ring takes no room: the card pads what the cells' border takes, on every side.
            className={`flex flex-col min-h-0 ${
              fullscreen
                ? "flex-1"
                : `bg-overlay ${framed("border-input", true)} rounded-dialog pixel:ring-inset pixel:px-col-1 pixel:py-row-1 shrink max-h-full`
            }`}
          >
            <OnCardProvider value={!fullscreen}>{keyed}</OnCardProvider>
          </div>
        </Dialog>
      </Modal>
      <SheetCard top={top} />
    </ModalOverlay>
  );
}

/**
 * Where each box was last sent by a key. The box reports its offset as of the last accepted
 * frame, so keys pressed before the next one go on from this target instead.
 */
const sent = new WeakMap<DirectHandle, number>();

/** Scrolls `box` for an arrow or page key pressed in a search field; false when the key is not one. */
export function scrollKey(box: DirectHandle | null, key: string): boolean {
  if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) return false;
  const at = box?.getScroll();
  const rect = box?.getRect();
  if (!box || !at || !rect) return true;
  const page = Math.max(1, rect.height - 1);
  const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : -page;
  const from = sent.get(box) ?? at.offset.row;
  const to = Math.min(Math.max(0, at.extent.height - rect.height), Math.max(0, from + step));
  sent.set(box, to);
  box.scrollTo(to, { smooth: false });
  return true;
}

/** The box's `onScroll`: its offset is current again, whatever moved it (keys, wheel, a reveal). */
function scrolled(box: DirectHandle | null): void {
  if (box) sent.delete(box);
}
