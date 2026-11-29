import { useRef, type ReactElement, type ReactNode } from "react";
import { Dialog, Modal, ModalOverlay, useRenderContext, type DirectHandle } from "sytui";
import { regionsFor } from "../shell/regions.ts";
import { Slot } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { revealIn } from "./extensions/reveal.ts";
import { IconButton } from "../ui/button.tsx";
import { useMetrics } from "../ui/metrics.ts";
import { px } from "../ui/space.ts";
import { HintLine } from "./hint-line.tsx";
import { Leave, Reveal } from "./ui.tsx";

/**
 * A full-screen sheet drawn like the pages (Usage, Stats, Settings): the shell's header and
 * status line around a title row with a close button, a scrolling padded body and the key hints.
 * Esc and a click outside close it through `onClose`.
 */
export function SheetPage({
  label,
  title,
  closeLabel,
  onClose,
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { gap } = theme.spacing[config.density];
  const body = useRef<DirectHandle>(null);
  const { page } = useMetrics();
  const shell = regionsFor(config.layout, columns, rows);
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && onClose()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog
          aria-label={label}
          className={`flex flex-col h-full w-full bg-canvas text-ink ${theme.typography.body}`}
        >
          {shell.header && (
            <div className="order-1 flex flex-col">
              <Slot id="header" />
            </div>
          )}
          <Reveal.Provider value={(target) => revealIn(body.current, target)}>
            <Leave.Provider value={onClose}>
              {/* The padding sits inside the scrolling box: on it, the last row is clipped by it. */}
              <div ref={body} className="order-3 flex flex-col flex-1 min-h-0 overflow-y-auto">
                <div className="flex flex-col py-1">{children}</div>
              </div>
            </Leave.Provider>
          </Reveal.Provider>
          <div className={`order-4 flex flex-col ${px(page)} bg-surface`}>
            <HintLine hints={config.sheets.hints} align="text-left" />
          </div>
          <div className="order-5 flex flex-col">
            <Slot id="statusline" />
          </div>
          {/* After the body in focus order, so a sheet opens with its own controls focused. */}
          <div className={`order-2 flex flex-row items-center ${px(page)} bg-surface ${gap}`}>
            <span className={`${theme.typography.body} ${theme.typography.strong} text-ink`}>
              {title}
            </span>
            <div className="flex-1" />
            {closeLabel !== "" && (
              <IconButton
                icon="close"
                variant="quiet"
                tabStop={false}
                label={closeLabel}
                shortcut="Esc"
                onPress={onClose}
              />
            )}
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
