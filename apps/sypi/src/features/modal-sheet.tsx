import { testIdKey } from "../ui/test-id.ts";
import { useEffect, useRef, type ReactElement, type ReactNode, type Ref } from "react";
import {
  Dialog,
  Modal,
  ModalOverlay,
  useFocusManagerRef,
  useRenderContext,
  type DirectHandle,
} from "sytui";
import { SheetFrame } from "../ui/sheet.tsx";
import { useCellCorners } from "../ui/rounded.tsx";
import type { Modal as ModalWidths } from "../theme/tokens.ts";
import { useEnvironment } from "../theme/context.tsx";
import { aboveSheets, sheetRefocus, useModalOpen } from "../ui/modals-open.ts";
import { useUiMode } from "../slots/slot.tsx";
import { useStore } from "../state/store.ts";

/** True on a phone or narrow window, and always in Zen, where every modal fills the screen. */
export function useFullscreen(): boolean {
  const { config } = useEnvironment();
  const zen = useUiMode() !== "full";
  const { columns } = useRenderContext().viewport;
  return zen || columns < config.responsive.narrowColumns;
}

/** The standard modals, smallest first, with the theme token class that draws each. */
const STANDARD = [
  ["sm", "w-modal-sm"],
  ["md", "w-modal-md"],
  ["lg", "w-modal-lg"],
  ["xl", "w-modal-xl"],
] as const;

/** The class of the smallest standard modal (`modal.sm` to `modal.xl`) that holds `wanted` columns; none when the ask is wider. */
export function standardModal(wanted: number, modal: ModalWidths): string | undefined {
  return STANDARD.find(([size]) => Number.parseFloat(modal[size]) >= wanted)?.[1];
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
  onKeyDown,
  fit = false,
  spotlight,
  hint = "esc close",
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  readonly onClose: () => void;
  /** Columns wanted on a window that has room: drawn at the smallest standard size (the theme's `modal` tokens) that holds it, capped to the window. */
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
  readonly onKeyDown?: (event: {
    readonly key: string;
    readonly modifiers: readonly unknown[];
    preventDefault(): void;
  }) => void;
  /** A short dialog that holds its content: on a narrow window it stays a card (the window's width, the content's height) instead of filling the screen. */
  readonly fit?: boolean;
  /** A quiet card near the top (the command palette), `top` rows down. The kit paints the one backdrop; no second scrim goes over it. */
  readonly spotlight?: { readonly top: number };
  /** The key hints under the content of Zen's full-screen sheet. */
  readonly hint?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { columns, rows } = useRenderContext().viewport;
  const { theme, actions } = useEnvironment();
  const zen = useUiMode() !== "full";
  const fullscreen = useFullscreen() && !fit;
  const cells = useCellCorners();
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
  const covered = useStore(aboveSheets, (value) => value);
  // The quiet palette asks for its exact width, not the next standard size up.
  const standard = spotlight === undefined ? standardModal(width, theme.modal) : undefined;
  const fixedBodyHeight =
    !fullscreen && height !== undefined
      ? Math.max(4, Math.min(height, Math.max(4, rows - 6)))
      : undefined;
  const frame = (
    <SheetFrame
      title={title}
      onClose={onClose}
      fill={fullscreen ? "bg-canvas" : "bg-overlay"}
      fullscreen={fullscreen}
      quiet={spotlight !== undefined && !zen}
      {...(zen && fullscreen ? { zenHint: hint } : {})}
      onScroll={scrolled}
      {...(scrollRef === undefined ? {} : { scrollRef })}
      {...(closeTestId === undefined ? {} : { closeTestId })}
      {...(footer === undefined ? {} : { footer })}
    >
      {fixedBodyHeight === undefined ? (
        children
      ) : (
        <div
          className="flex flex-col min-h-0 overflow-y-auto"
          style={{ height: `${fixedBodyHeight}rem` }}
        >
          {children}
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
      isDismissable={!covered}
      onOpenChange={(next) => !next && !covered && onClose()}
      className={`w-full h-full flex flex-col items-center ${spotlight === undefined ? "justify-center" : "justify-start"} ${fullscreen ? "bg-canvas" : `${spotlight === undefined ? "bg-scrim" : ""} px-2 py-row-1`}`}
      {...(spotlight === undefined || fullscreen
        ? {}
        : { style: { paddingTop: `${spotlight.top}rem` } })}
    >
      <Modal className={fullscreen ? "w-full h-full" : "max-h-full"}>
        <Dialog
          aria-label={label}
          data-testid={testId ?? `modal-${testIdKey(label)}`}
          className={`flex flex-col ${fullscreen ? `w-modal-full h-full` : `max-h-full ${standard ?? ""}`}`}
          {...(fullscreen
            ? {}
            : {
                style:
                  standard === undefined
                    ? { width: `${Math.min(width, columns - 2)}ch` }
                    : { maxWidth: `${columns - 2}ch` },
              })}
        >
          {/* No rise-in: a dialog must already be where it stays, or a click or a measure just after it opens lands a row off. */}
          {fullscreen ? (
            keyed
          ) : (
            <div
              className={`flex flex-col min-h-0 shrink max-h-full ${
                cells ? "" : "rounded-dialog border border-hair bg-overlay"
              }`}
            >
              {keyed}
            </div>
          )}
        </Dialog>
      </Modal>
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
export function scrolled(box: DirectHandle | null): void {
  if (box) sent.delete(box);
}
