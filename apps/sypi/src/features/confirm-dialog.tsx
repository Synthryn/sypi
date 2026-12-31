import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { Button } from "../ui/button.tsx";
import { GrantButton } from "../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../ui/grant-text.tsx";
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
  grants,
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
  /** Set where Confirm grants, installs, enables or saves something: names what `message` holds, which is then shown to its end first. */
  readonly grants?: string;
  /** Columns wanted on a window that has room. */
  readonly width?: number;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly testId?: string;
}): ReactElement | null {
  const { theme } = useEnvironment();
  const gate = useGrantGate(grants ?? "");
  if (!isOpen) return null;
  const rest = grants !== undefined && gate.rest;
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
          <GrantButton
            rest={rest}
            label={confirm}
            variant={isDangerTone(tone) ? "destructive" : "primary"}
            onPress={grants === undefined ? onConfirm : () => gate.allow(onConfirm)}
            autoFocus
          />
        </>
      }
    >
      <GrantText gate={gate} className={`${theme.typography.body} text-subtle`}>
        {message}
      </GrantText>
    </ModalSheet>
  );
}
