import * as sytui from "@synthryn/sytui";
import { useEffect, type ReactElement } from "react";
import type { TerminalColors } from "../../theme/terminal.ts";
import type { ColorScheme } from "../../theme/tokens.ts";

interface ReportsScheme {
  readonly evidence?: { readonly replies?: { readonly colorScheme?: ColorScheme | null } | null };
}

/** The published SyTUI alpha does not report the terminal's scheme yet; without it the system decides. */
const useTerminal: () => ReportsScheme | undefined =
  (sytui as { readonly useEnvironment?: () => ReportsScheme }).useEnvironment ?? (() => undefined);

function useTerminalScheme(): ColorScheme | undefined {
  try {
    const terminal = useTerminal();
    return terminal?.evidence?.replies?.colorScheme ?? undefined;
  } catch {
    return undefined; // no running SyTUI app (unit tests)
  }
}

/** Whether this SyTUI reports the terminal's colours and light or dark: the Terminal theme and following need both. */
export const terminalReports = "useTerminalColors" in sytui;

export type AskColors = () => Promise<TerminalColors | null>;

/** The published SyTUI alpha cannot ask for the terminal's colours yet. */
const useAsk: () => AskColors | undefined =
  (sytui as { readonly useTerminalColors?: () => AskColors }).useTerminalColors ??
  (() => undefined);

function useAskColors(): AskColors | undefined {
  try {
    return useAsk();
  } catch {
    return undefined; // no running SyTUI app (unit tests)
  }
}

/**
 * Draws nothing; reports the terminal's light or dark background now and whenever it changes, and
 * hands over the call that asks for its colours.
 */
export function TerminalSchemeBridge({
  onScheme,
  onAsk,
}: {
  readonly onScheme: (scheme: ColorScheme | undefined) => void;
  readonly onAsk: (ask: AskColors | undefined) => void;
}): ReactElement {
  const scheme = useTerminalScheme();
  const ask = useAskColors();
  useEffect(() => onAsk(ask), [onAsk, ask]);
  useEffect(() => onScheme(scheme), [onScheme, scheme]);
  return <span />;
}
