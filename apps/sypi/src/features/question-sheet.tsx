import type { ReactElement } from "react";
import type { ClientStore } from "../state/client-store.ts";
import type { Store } from "../state/create-store.ts";
import { useStore } from "../state/store.ts";
import { Button } from "../ui/button.tsx";
import { GrantButton } from "../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../ui/grant-text.tsx";
import { ModalSheet } from "./modal-sheet.tsx";

/** A yes/no question put to the person; `accept` runs only when they answer yes. */
export interface Question {
  readonly title: string;
  readonly body: string;
  readonly yes: string;
  readonly no: string;
  /** Set where going ahead grants, enables, saves or sends something: names what `body` holds, which is then shown to its end first. */
  readonly grants?: string;
  readonly accept: () => void;
  /** Runs when the person answers no, presses Esc or closes the sheet. */
  readonly decline?: () => void;
  /** A third choice between No and Yes, for a question with two ways to go ahead. */
  readonly alternative?: { readonly label: string; readonly accept: () => void };
  /** The session that was active when the question opened: it is closed unanswered if that changes. */
  readonly session: string | undefined;
}

/** Closes the pending question without acting when the active session is no longer the one it was asked in. */
export function closeOnSessionChange(
  question: Store<Question | undefined>,
  client: ClientStore,
): () => void {
  return client.subscribe(() => {
    const open = question.get();
    if (open !== undefined && open.session !== client.get().activeSessionId)
      question.set(undefined);
  });
}

/** The modal for the pending question: Yes is focused (Enter), Esc, the close icon and No dismiss it. */
export function QuestionSheet({
  question,
}: {
  readonly question: Store<Question | undefined>;
}): ReactElement | null {
  const current = useStore(question, (value) => value);
  const gate = useGrantGate(current?.grants ?? "");
  if (current === undefined) return null;
  const { alternative, grants } = current;
  const rest = grants !== undefined && gate.rest;
  const close = (): void => question.set(undefined);
  const decline = (): void => {
    close();
    current.decline?.();
  };
  const goAhead = (accept: () => void): void => {
    const go = (): void => {
      close();
      accept();
    };
    if (grants === undefined) go();
    else gate.allow(go);
  };
  return (
    <ModalSheet
      label={current.title}
      title={current.title}
      onClose={decline}
      width={60}
      footer={
        <>
          <Button label={current.no} variant="cancel" iconOnly={false} onPress={decline} />
          {alternative === undefined ? null : (
            <GrantButton
              rest={rest}
              label={alternative.label}
              primary={false}
              onPress={() => goAhead(alternative.accept)}
            />
          )}
          <GrantButton
            rest={rest}
            label={current.yes}
            autoFocus
            onPress={() => goAhead(current.accept)}
          />
        </>
      }
    >
      <GrantText gate={gate}>
        <span className="text-subtle break-words">{current.body}</span>
      </GrantText>
    </ModalSheet>
  );
}
