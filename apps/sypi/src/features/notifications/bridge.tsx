import { useNotify, type SytuiEnvironment, type SytuiNotify } from "@synthryn/sytui";
import type { ReactElement } from "react";
import { useTerminalEnvironment } from "../environment/host.ts";

/** What the drawing tree lends to code outside React: the terminal's notify call and environment. */
export interface TerminalLink {
  notify: SytuiNotify | undefined;
  environment: SytuiEnvironment | undefined;
}

function useOptionalNotify(): SytuiNotify | undefined {
  try {
    return useNotify();
  } catch {
    return undefined; // no running SyTUI app (unit tests)
  }
}

/** Draws nothing; keeps `link` pointing at the live terminal services. */
export function TerminalBridge({ link }: { readonly link: TerminalLink }): ReactElement {
  link.notify = useOptionalNotify();
  link.environment = useTerminalEnvironment();
  return <span />;
}
