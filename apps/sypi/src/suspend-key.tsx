import { useEffect } from "react";
import { useApp } from "sytui";
import type { ActionRegistry } from "./actions/registry.ts";

export const APP_SUSPEND = "app.suspend";

/** Gives `app.suspend` its behaviour: SyTUI's job-control stop, which repaints after `fg`. */
export function SuspendKey({ actions }: { readonly actions: ActionRegistry }): null {
  const app = useApp();
  useEffect(
    () =>
      actions.provide({
        id: APP_SUSPEND,
        title: "Suspend to shell",
        run: () => {
          if (process.platform === "win32")
            return { ok: false, reason: "Windows terminals have no job control to suspend to." };
          app.suspend();
          return { ok: true };
        },
      }),
    [actions, app],
  );
  return null;
}
