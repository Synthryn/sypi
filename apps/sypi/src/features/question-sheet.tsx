import type { ReactElement } from "react";
import type { Store } from "../state/create-store.ts";
import { useStore } from "../state/store.ts";
import { Button } from "../ui/button.tsx";
import { ModalSheet } from "./modal-sheet.tsx";

/** A yes/no question put to the person; `accept` runs only when they answer yes. */
export interface Question {
  readonly title: string;
  readonly body: string;
  readonly yes: string;
  readonly no: string;
  readonly accept: () => void;
}

/** The modal for the pending question: Yes is focused (Enter), Esc, the close icon and No dismiss it. */
export function QuestionSheet({
  question,
}: {
  readonly question: Store<Question | undefined>;
}): ReactElement | null {
  const current = useStore(question, (value) => value);
  if (current === undefined) return null;
  const close = (): void => question.set(undefined);
  return (
    <ModalSheet
      label={current.title}
      title={current.title}
      onClose={close}
      width={60}
      footer={
        <>
          <Button label={current.no} variant="cancel" iconOnly={false} onPress={close} />
          <Button
            label={current.yes}
            variant="primary"
            iconOnly={false}
            autoFocus
            onPress={() => {
              close();
              current.accept();
            }}
          />
        </>
      }
    >
      <span className="text-subtle break-words">{current.body}</span>
    </ModalSheet>
  );
}
