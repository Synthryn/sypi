import type { ReactElement, ReactNode } from "react";
import { Dialog, Modal, ModalOverlay, useRenderContext, type DirectHandle } from "sytui";
import { Appear } from "../ui/appear.tsx";
import { useMotion } from "../ui/motion.ts";
import { SheetFrame } from "../ui/sheet.tsx";
import { useEnvironment } from "../theme/context.tsx";

/** Rows a bottom sheet starts below its resting place and slides up from. */
const SLIDE_ROWS = 4;

/**
 * Every dialog of the app: the kit's sheet frame (title, close icon, footer) inside a modal over a
 * scrim. On a narrow window it is a full-width bottom sheet that slides up; elsewhere it is centred
 * `width` cells wide and rises in. Esc, the close icon and a press on the scrim call `onClose`.
 */
export function ModalSheet({
  label,
  title,
  onClose,
  width,
  footer,
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  readonly onClose: () => void;
  /** Cells wide on a window that has room; capped to the window. */
  readonly width: number;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const { config } = useEnvironment();
  const { columns } = useRenderContext().viewport;
  const sheet = columns < config.responsive.narrowColumns;
  const slide = useMotion(0, "standard", "out", 1);
  const frame = (
    <SheetFrame title={title} onClose={onClose} {...(footer === undefined ? {} : { footer })}>
      {children}
    </SheetFrame>
  );
  return (
    <ModalOverlay
      isOpen
      isDismissable
      onOpenChange={(next) => !next && onClose()}
      className={`w-full h-full flex flex-col items-center ${sheet ? "justify-end" : "justify-center"}`}
    >
      <Modal className={sheet ? "w-full" : ""}>
        <Dialog
          aria-label={label}
          className="flex flex-col"
          style={{ width: sheet ? "100%" : `${Math.min(width, columns - 2)}ch` }}
        >
          {sheet ? (
            <div style={{ marginBottom: `-${Math.round(slide * SLIDE_ROWS)}rem` }}>{frame}</div>
          ) : (
            <Appear>{frame}</Appear>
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
