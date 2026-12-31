import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { useGuard } from "../../ui/press-guard.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import type { HomeFolderQuestion } from "./index.ts";

const WORDS =
  "SyPi was started in your home folder. The agent can read and change files anywhere under it, and commands run from here. Work here anyway?";

export function HomeFolderDialog({
  question,
}: {
  readonly question: HomeFolderQuestion;
}): ReactElement | null {
  const open = useStore(question.open, (value) => value);
  return open ? <Asked question={question} /> : null;
}

/** It opens by itself as the app starts: a key typed too early answers nothing. */
function Asked({ question }: { readonly question: HomeFolderQuestion }): ReactElement {
  const { config } = useEnvironment();
  const gate = useGrantGate(WORDS);
  const ready = useGuard(config.ask.permissionGuardMillis);
  const allow = (answer: () => void): void => {
    if (ready) gate.allow(answer);
  };
  return (
    <ModalSheet
      label="Work in your home folder?"
      title="Work in your home folder?"
      testId="home-folder-dialog"
      width={64}
      onClose={() => question.no()}
      footer={
        <>
          <Button label="No, quit" variant="secondary" onPress={() => question.no()} />
          <GrantButton
            rest={gate.rest}
            label="Never ask again"
            primary={false}
            variant="quiet"
            onPress={() => allow(() => question.never())}
          />
          <GrantButton
            rest={gate.rest}
            label="Yes"
            autoFocus
            onPress={() => allow(() => question.yes())}
          />
        </>
      }
    >
      <GrantText gate={gate}>
        <span className="text-subtle">{WORDS}</span>
      </GrantText>
    </ModalSheet>
  );
}
