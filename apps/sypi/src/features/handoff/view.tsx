import type { ReactElement } from "react";
import { TextArea, useRenderContext } from "sytui";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";

/** The review sheet: the summary being written, then edited, then used. */
export interface HandoffSheet {
  readonly phase: "generating" | "ready" | "starting" | "failed";
  readonly askId: string;
  readonly text: string;
  readonly reason: string;
}

/** Rows kept for the sheet's own chrome (title, buttons, padding) around the summary box. */
const CHROME_ROWS = 12;

export function HandoffView({
  sheet,
  onChange,
  onStart,
  onClose,
}: {
  readonly sheet: Store<HandoffSheet | undefined>;
  readonly onChange: (text: string) => void;
  readonly onStart: () => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const current = useStore(sheet, (value) => value);
  const { config } = useEnvironment();
  const { rows } = useRenderContext().viewport;
  if (current === undefined) return null;
  const ui = config.handoff;
  const height = Math.max(6, Math.min(20, rows - CHROME_ROWS));
  return (
    <ModalSheet
      label={ui.title}
      title={ui.title}
      onClose={onClose}
      width={90}
      footer={
        <>
          <Button label={ui.cancel} variant="cancel" iconOnly={false} onPress={onClose} />
          <Button
            label={ui.confirm}
            variant="primary"
            iconOnly={false}
            disabled={current.phase !== "ready" || current.text.trim() === ""}
            onPress={onStart}
          />
        </>
      }
    >
      <div className="flex flex-col gap-1">
        {current.phase === "failed" && (
          <span className="text-danger break-words">
            {fill(ui.failed, { reason: current.reason })}
          </span>
        )}
        {/* Always drawn, so the sheet opens with the box focused and the text lands in it once written. */}
        {current.phase !== "failed" && (
          <div
            className="flex flex-col shrink-0 bg-surface px-2"
            style={{ height: `${height}rem` }}
          >
            <TextArea
              data-testid={"handoff-text"}
              autoFocus
              className={`h-full w-full ${fieldInk(current.text)}`}
              placeholder={current.phase === "generating" ? ui.generating : ui.placeholder}
              value={current.text}
              onChange={onChange}
            />
          </div>
        )}
      </div>
    </ModalSheet>
  );
}
