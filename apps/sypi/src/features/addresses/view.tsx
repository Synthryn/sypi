import { useRef, type ReactElement } from "react";
import { Input, type DirectHandle } from "sytui";
import type { Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { ModalSheet } from "../modal-sheet.tsx";

/** The Open address sheet: the typed address, then what it names or why it could not be read. */
export interface AddressSheet {
  readonly address: string;
  readonly phase: "editing" | "loading" | "done" | "failed";
  readonly text: string;
  readonly reason: string;
}

export function AddressSheetView({
  sheet,
  onType,
  onOpen,
  onClose,
}: {
  readonly sheet: Store<AddressSheet | undefined>;
  readonly onType: (address: string) => void;
  readonly onOpen: () => void;
  readonly onClose: () => void;
}): ReactElement | null {
  const current = useStore(sheet, (value) => value);
  const { config } = useEnvironment();
  const field = useRef<DirectHandle>(null);
  if (current === undefined) return null;
  const ui = config.addresses;
  return (
    <ModalSheet
      label={ui.title}
      title={ui.title}
      onClose={onClose}
      width={90}
      initialFocus={field}
      footer={
        <>
          <Button label={ui.close} variant="quiet" iconOnly={false} onPress={onClose} />
          <Button
            label={ui.open}
            variant="primary"
            iconOnly={false}
            disabled={current.phase === "loading" || current.address.trim() === ""}
            onPress={onOpen}
          />
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <Input
          ref={field}
          aria-label={ui.title}
          className="w-full min-w-0 text-ink"
          placeholder={ui.placeholder}
          value={current.address}
          onChange={onType}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onOpen();
            }
          }}
        />
        {current.phase === "loading" && <span className="text-subtle">{ui.loading}</span>}
        {current.phase === "failed" && (
          <span className="text-danger break-words">
            {fill(ui.failed, { reason: current.reason })}
          </span>
        )}
        {current.phase === "done" && (
          <span className="whitespace-pre-wrap break-words text-ink">{current.text}</span>
        )}
      </div>
    </ModalSheet>
  );
}
