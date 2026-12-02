import { createElement } from "react";
import type { QuitSource } from "../../runtime/quit.ts";
import type { Feature } from "../feature.ts";
import { createQuitControl, QUIT_SETTINGS_ACTION, type QuitControl } from "./model.ts";
import { QuitDialog } from "./view.tsx";

const QUIT_ACTION = "app.quit";

/**
 * Quitting while work runs: the dialog (keep it running in the background or stop it, optionally
 * remembered) and the standing preference. It replaces the plain exit behind `app.quit` and needs
 * the runtime's source and the app's `exit`, so it is built per client.
 */
export function quitFeature(deps: { readonly source: QuitSource; readonly exit: () => void }): {
  readonly feature: Feature;
  readonly control: QuitControl;
} {
  let rememberDefault = false;
  let runtimeWaitMs = 0;
  const control = createQuitControl(
    deps.source,
    deps.exit,
    () => rememberDefault,
    () => runtimeWaitMs,
  );
  const feature: Feature = {
    id: "quit",
    install: ({ slots, actions, config }) => {
      const follow = (): void => {
        rememberDefault = config.get().quit.rememberDefault;
        runtimeWaitMs = config.get().quit.runtimeWaitMs;
      };
      follow();
      const stop = config.subscribe(follow);
      const dialog = slots.register({
        slot: "palette",
        owner: "quit",
        op: { kind: "add" },
        render: () => createElement(QuitDialog, { control }),
      });
      const undo = [
        actions.provide({ id: QUIT_ACTION, title: "Quit", run: () => control.request() }),
        actions.provide({
          id: QUIT_SETTINGS_ACTION,
          title: "Quit settings",
          slash: ["quit-settings"],
          run: () => control.openSettings(),
        }),
      ];
      return () => {
        for (const step of undo.toReversed()) step();
        if (dialog.ok) dialog.registration.dispose();
        stop();
      };
    },
  };
  return { feature, control };
}
