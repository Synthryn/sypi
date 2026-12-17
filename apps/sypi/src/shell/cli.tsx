import type { ReactElement } from "react";
import type { AppStore } from "../state/app-state.ts";
import { ZenShell } from "./zen.tsx";

/**
 * The Minimal presentation: a plain scrolling CLI session. The conversation runs the full width,
 * the status line and the prompt close the screen; the interface's slots (`ui.mode` "minimal")
 * draw the CLI's own welcome, messages, tool lines, prompt and menu.
 */
export function CliShell({ app }: { readonly app: AppStore }): ReactElement {
  return <ZenShell app={app} statusAbove />;
}
