import type { ReactElement } from "react";
import { createStore, type Store } from "../../state/create-store.ts";
import { useStore } from "../../state/store.ts";
import { ConfirmDialog } from "../confirm-dialog.tsx";

interface Pending {
  readonly name: string;
  readonly commands: readonly string[];
  readonly answer: (yes: boolean) => void;
}

/** The question a project prompt asks before its `!` commands run: nothing in a repository runs unasked. */
export interface Consent {
  readonly pending: Store<Pending | undefined>;
  ask(name: string, commands: readonly string[]): Promise<boolean>;
}

export function createConsent(): Consent {
  const pending = createStore<Pending | undefined>(undefined);
  return {
    pending,
    ask: (name, commands) =>
      new Promise<boolean>((resolve) => {
        pending.get()?.answer(false);
        pending.set({
          name,
          commands,
          answer: (yes) => {
            pending.set(undefined);
            resolve(yes);
          },
        });
      }),
  };
}

export function ConsentSheet({ consent }: { readonly consent: Consent }): ReactElement | null {
  const asked = useStore(consent.pending, (p) => p);
  if (asked === undefined) return null;
  return (
    <ConfirmDialog
      title={`Run the commands in the project prompt "${asked.name}"?`}
      message={
        <>
          <span>The project's prompt runs these in the workspace before it is filled in:</span>
          {asked.commands.map((command, at) => (
            <span key={at}>{`  $ ${command}`}</span>
          ))}
        </>
      }
      confirm="Run"
      grants={JSON.stringify(asked.commands)}
      width={72}
      testId="prompt-consent"
      onConfirm={() => asked.answer(true)}
      onClose={() => asked.answer(false)}
    />
  );
}
