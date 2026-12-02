import { testIdKey } from "../ui/test-id.ts";
import type { ReactElement, ReactNode, Ref, RefObject } from "react";
import { Dialog, Modal, ModalOverlay, useRenderContext, type DirectHandle } from "sytui";
import { SheetFrame } from "../ui/sheet.tsx";
import { useEnvironment } from "../theme/context.tsx";

/** True on a phone or narrow window, where every modal fills the screen. */
export function useFullscreen(): boolean {
  const { config } = useEnvironment();
  return useRenderContext().viewport.columns < config.responsive.narrowColumns;
}

/** The smallest standard modal width (sm, md, lg, xl) that holds `wanted` columns; a wider ask is kept. */
export function standardWidth(wanted: number, sizes: readonly number[]): number {
  return sizes.toSorted((a, b) => a - b).find((size) => size >= wanted) ?? wanted;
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
  footer,
  initialFocus,
  scrollRef,
  closeTestId,
  onKeyDown,
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  readonly onClose: () => void;
  /** Columns wanted on a window that has room: drawn at the smallest standard size (`responsive.modal*`) that holds it, capped to the window. */
  readonly width: number;
  readonly footer?: ReactNode;
  /** The element that takes focus on open, when it is not the first control. */
  readonly initialFocus?: RefObject<DirectHandle | null>;
  /** The scrolling content box, for a view that pages it from a search field. */
  readonly scrollRef?: Ref<DirectHandle>;
  /** Test id of the close icon when another sheet may be open beneath (default `modal-close`). */
  readonly closeTestId?: string;
  /** Keys pressed anywhere in the modal, e.g. to page the content while a button has focus. */
  readonly onKeyDown?: (event: {
    readonly key: string;
    readonly modifiers: readonly unknown[];
    preventDefault(): void;
  }) => void;
  readonly children: ReactNode;
}): ReactElement {
  const { columns } = useRenderContext().viewport;
  const { config } = useEnvironment();
  const fullscreen = useFullscreen();
  const sized = standardWidth(width, config.responsive.modalWidths);
  const frame = (
    <SheetFrame
      title={title}
      onClose={onClose}
      fullscreen={fullscreen}
      {...(scrollRef === undefined ? {} : { scrollRef })}
      {...(closeTestId === undefined ? {} : { closeTestId })}
      {...(footer === undefined ? {} : { footer })}
    >
      {children}
    </SheetFrame>
  );
  const keyed =
    onKeyDown === undefined ? (
      frame
    ) : (
      <div className="flex flex-col flex-1 min-h-0 max-h-full" onKeyDown={onKeyDown}>
        {frame}
      </div>
    );
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(next) => !next && onClose()}
      {...(initialFocus === undefined ? {} : { initialFocus })}
      className={`w-full h-full flex flex-col items-center justify-center bg-canvas ${fullscreen ? "" : "px-2 py-[16px]"}`}
    >
      <Modal className={fullscreen ? "w-full h-full" : "max-h-full"}>
        <Dialog
          aria-label={label}
          data-testid={`modal-${testIdKey(label)}`}
          className={`flex flex-col ${fullscreen ? "w-full h-full" : "max-h-full"}`}
          {...(fullscreen ? {} : { style: { width: `${Math.min(sized, columns - 2)}ch` } })}
        >
          {/* No rise-in: a dialog must already be where it stays, or a click or a measure just after it opens lands a row off. */}
          {fullscreen ? (
            keyed
          ) : (
            <div className="flex flex-col min-h-0 shrink max-h-full">{keyed}</div>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Scrolls `box` for an arrow or page key pressed in a search field; false when the key is not one. */
export function scrollKey(box: DirectHandle | null, key: string): boolean {
  if (!["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(key)) return false;
  const at = box?.getScroll();
  const rect = box?.getRect();
  if (!box || !at || !rect) return true;
  const page = Math.max(1, rect.height - 1);
  const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : -page;
  box.scrollTo(Math.max(0, at.offset.row + step), { smooth: false });
  return true;
}
