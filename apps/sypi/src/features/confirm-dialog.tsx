import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { Button } from "../ui/button.tsx";
import { isDangerTone, type Tone } from "../ui/tone.ts";
import { ModalSheet } from "./modal-sheet.tsx";

/** A short question over the scrim with Cancel and a confirm action: the app's one modal frame, kept a card on narrow windows. */
export function ConfirmDialog({
  isOpen = true,
  title,
  message,
  confirm = "Confirm",
  cancel = "Cancel",
  tone = "accent",
  width = 56,
  onConfirm,
  onClose,
  testId,
}: {
  readonly isOpen?: boolean;
  readonly title: string;
  readonly message: ReactNode;
  readonly confirm?: string;
  readonly cancel?: string;
  readonly tone?: Extract<Tone, "accent" | "danger" | "error">;
  /** Columns wanted on a window that has room. */
  readonly width?: number;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly testId?: string;
}): ReactElement | null {
  const { theme } = useEnvironment();
  if (!isOpen) return null;
  return (
    <ModalSheet
      label={title}
      title={title}
      width={width}
      fit
      onClose={onClose}
      {...(testId === undefined ? {} : { testId })}
      footer={
        <>
          <Button label={cancel} variant="secondary" onPress={onClose} />
          <Button
            label={confirm}
            variant={isDangerTone(tone) ? "destructive" : "primary"}
            onPress={onConfirm}
            autoFocus
          />
        </>
      }
    >
      <div className={`flex flex-col ${theme.typography.body} text-subtle`}>{message}</div>
    </ModalSheet>
  );
}
