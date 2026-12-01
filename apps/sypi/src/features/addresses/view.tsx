import type { ReactElement } from "react";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { ModalSheet } from "../modal-sheet.tsx";

/** What the viewer shows: the address followed, then its text or why it could not be read. */
export interface Viewed {
  readonly address: string;
  readonly phase: "loading" | "done" | "failed";
  readonly text: string;
  readonly reason: string;
}

/** Longest text drawn; the rest is counted, not mounted. */
const MAX_LINES = 2000;

export function AddressViewer({
  viewed,
  onClose,
}: {
  readonly viewed: Store<Viewed | undefined>;
  readonly onClose: () => void;
}): ReactElement | null {
  const current = useStore(viewed, (value) => value);
  const { config, theme } = useEnvironment();
  if (current === undefined) return null;
  const ui = config.addresses;
  const lines = current.text.split("\n");
  const shown = lines.length > MAX_LINES ? lines.slice(0, MAX_LINES).join("\n") : current.text;
  return (
    <ModalSheet
      label={ui.title}
      title={current.address}
      onClose={onClose}
      width={90}
      footer={<Button label={ui.close} variant="secondary" iconOnly={false} onPress={onClose} />}
    >
      <div className="flex flex-col">
        {current.phase === "loading" && <span className="text-subtle">{ui.loading}</span>}
        {current.phase === "failed" && (
          <span className="text-danger break-words">{current.reason}</span>
        )}
        {current.phase === "done" && (
          <span className={`whitespace-pre-wrap break-words text-ink ${theme.typography.mono}`}>
            {shown}
          </span>
        )}
        {current.phase === "done" && lines.length > MAX_LINES && (
          <span className="text-subtle">
            {fill(ui.more, { n: String(lines.length - MAX_LINES) })}
          </span>
        )}
      </div>
    </ModalSheet>
  );
}
