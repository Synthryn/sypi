import type { ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import type { HomeFolderQuestion } from "./index.ts";

/** The home-folder question: No leaves, Yes goes on this once, Never ask again goes on and is saved. */
export function HomeFolderDialog({
  question,
}: {
  readonly question: HomeFolderQuestion;
}): ReactElement | null {
  const open = useStore(question.open, (value) => value);
  if (!open) return null;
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
          <Button label="Never ask again" variant="quiet" onPress={() => question.never()} />
          <Button label="Yes" variant="primary" autoFocus onPress={() => question.yes()} />
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <span className="text-subtle">
          SyPi was started in your home folder. The agent can read and change files anywhere under
          it, and commands run from here. Work here anyway?
        </span>
      </div>
    </ModalSheet>
  );
}
