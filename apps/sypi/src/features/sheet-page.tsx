import { useRef, type ReactElement, type ReactNode } from "react";
import type { DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import { revealIn } from "./extensions/reveal.ts";
import { HintLine } from "./hint-line.tsx";
import { ModalSheet, scrollKey } from "./modal-sheet.tsx";
import { useUiMode } from "../slots/slot.tsx";
import { Leave, Reveal } from "../ui/page-focus.ts";

/**
 * The manager sheets (extensions, MCP, permissions, destinations, tokens, Git host) as a modal:
 * a centred dialog on a desktop window and fullscreen on a phone, with the key hints in the
 * footer. Esc, the close icon and a press on the scrim close it through `onClose`.
 */
export function SheetPage({
  label,
  title,
  onClose,
  width = 100,
  footer,
  children,
}: {
  /** The accessible name of the dialog. */
  readonly label: string;
  readonly title: string;
  /** Kept for callers that set it; the close icon always shows with the shared label. */
  readonly closeLabel?: string;
  readonly onClose: () => void;
  /** Cells wide on a window that has room. */
  readonly width?: number;
  /** Actions kept in view above the key hints. */
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}): ReactElement {
  const { config } = useEnvironment();
  const body = useRef<DirectHandle>(null);
  const zen = useUiMode() !== "full";
  return (
    <ModalSheet
      label={label}
      title={title}
      onClose={onClose}
      width={width}
      scrollRef={body}
      hint={config.sheets.hints.replace(/ {2,}/gu, " · ")}
      onKeyDown={(event) => {
        // Focus can land on a button (the close icon, a footer action) once the control that held
        // it goes away; the page keys still page the body. Arrows stay with the focused control.
        const page = event.key === "PageDown" || event.key === "PageUp";
        if (page && event.modifiers.length === 0 && scrollKey(body.current, event.key))
          event.preventDefault();
      }}
      footer={
        <div className="flex flex-col flex-1 min-w-0">
          {footer}
          {zen ? null : (
            <HintLine hints={config.sheets.hints} align="text-left" width={width - 6} />
          )}
        </div>
      }
    >
      <Reveal.Provider value={(target) => revealIn(body.current, target)}>
        <Leave.Provider value={onClose}>{children}</Leave.Provider>
      </Reveal.Provider>
    </ModalSheet>
  );
}
