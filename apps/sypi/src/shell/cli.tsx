import type { ReactElement } from "react";
import { UiModeProvider } from "../slots/slot.tsx";
import type { AppStore } from "../state/app-state.ts";
import { ZenShell } from "./zen.tsx";

/** The Minimal presentation: a plain scrolling CLI session. Draws the Zen shell until its own lands. */
export function CliShell({ app }: { readonly app: AppStore }): ReactElement {
  return (
    <UiModeProvider value="zen">
      <ZenShell app={app} />
    </UiModeProvider>
  );
}
