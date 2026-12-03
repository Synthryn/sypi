import type { ReactElement, ReactNode } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";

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
  return (
    <ModalOverlay isOpen className="w-full h-full flex flex-col justify-end">
      <Modal className="w-full">
        <Dialog aria-label={label} className="flex flex-col w-full">
          <div
            className="flex flex-col w-full"
            onKeyDown={(event) => {
              if (onChord(event)) event.preventDefault();
            }}
          >
            {children}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
