import { useEffect, useRef, type ReactElement } from "react";
import {
  Dialog,
  Modal,
  type DirectHandle,
  ModalOverlay,
  TerminalSurface,
  useRenderContext,
} from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useAlone, useModalOpen } from "../../ui/modals-open.ts";
import type { EditSession } from "./model.ts";

/** Rows the title line and the hint take above and below the editor. */
const CHROME_ROWS = 2;

/** The editor on a terminal surface over the whole window; leaving it by the escape chord abandons the edit. */
export function DraftEditorView({
  edit,
  done,
  cancel,
  title = "Editing the draft · Ctrl+\\ leaves without saving",
}: {
  readonly edit: EditSession;
  /** The editor ended by itself, successfully. */
  readonly done: () => void;
  /** The escape chord returned to the app, or the editor failed. */
  readonly cancel: () => void;
  readonly title?: string;
}): ReactElement {
  const { actions } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  // The editor owns every key: a card that waits must not answer to one typed here.
  useAlone(true);
  useModalOpen(actions);
  const surface = useRef<DirectHandle>(null);
  useEffect(() => surface.current?.focus(), []);
  return (
    <ModalOverlay
      isOpen
      isKeyboardDismissDisabled
      className={() => "w-full h-full flex flex-col bg-canvas"}
    >
      <Modal className={() => "w-full h-full"}>
        <Dialog aria-label="Edit draft" className={() => "flex flex-col w-full h-full"}>
          <span className="text-subtle px-1">{title}</span>
          <TerminalSurface
            ref={surface}
            label="Draft editor"
            command={edit.command}
            args={[...edit.args, edit.file]}
            cwd={edit.cwd}
            columns={Math.max(1, columns)}
            rows={Math.max(1, rows - CHROME_ROWS)}
            onEscape={cancel}
            onExit={(exit) => (exit.code === 0 ? done() : cancel())}
          />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
