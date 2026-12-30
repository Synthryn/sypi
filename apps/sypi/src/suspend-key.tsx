import { useEffect } from "react";
import { useApp } from "@synthryn/sytui";
import { formatChord } from "./actions/chord-text.ts";
import type { ActionRegistry } from "./actions/registry.ts";
import { hasJobControlShell } from "./job-control.ts";

export const APP_SUSPEND = "app.suspend";
export const undoHint = (chord: string): string =>
  `${formatChord(chord)} undid. It stops SyPi only while the message box is empty.`;
const STOPPED_LINE = "\nSyPi is stopped. Type fg to return.\n";
export const NO_SHELL =
  "SyPi was not suspended: no shell is here to bring it back. Start it from a shell to suspend it.";

type WithTerminal = (work: () => void) => Promise<unknown>;

/** Gives `app.suspend` its behaviour: a job-control stop, which repaints after `fg`. */
export function SuspendKey({ actions }: { readonly actions: ActionRegistry }): null {
  // The published SyTUI alpha cannot lend its terminal, so it stops without the line about `fg`.
  const app: ReturnType<typeof useApp> & { readonly withTerminal?: WithTerminal } = useApp();
  useEffect(
    () =>
      actions.provide({
        id: APP_SUSPEND,
        run: async () => {
          if (process.platform === "win32")
            return { ok: false, reason: "Windows terminals have no job control to suspend to." };
          // Stopped as a terminal's own command, nothing could ever continue it.
          if (!hasJobControlShell()) {
            void actions.run("toast.show", JSON.stringify({ text: NO_SHELL, tone: "warning" }));
            return { ok: false, reason: NO_SHELL };
          }
          if (app.withTerminal === undefined) app.suspend();
          else
            await app.withTerminal(() => {
              process.stdout.write(STOPPED_LINE);
              // What SyTUI's own suspend does: stop the whole job, and go on after `fg`.
              process.kill(0, "SIGSTOP");
            });
          return { ok: true };
        },
      }),
    [actions, app],
  );
  return null;
}
