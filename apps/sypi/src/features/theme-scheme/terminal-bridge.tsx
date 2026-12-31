import { useTerminalColors } from "@synthryn/sytui";
import { useEffect, type ReactElement } from "react";
import type { TerminalColors } from "../../theme/terminal.ts";
import type { ColorScheme } from "../../theme/tokens.ts";
import { useTerminalEnvironment } from "../environment/host.ts";

export type AskColors = () => Promise<TerminalColors | null>;

function useAskColors(): AskColors | undefined {
  try {
    return useTerminalColors();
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
  const scheme = useTerminalEnvironment().evidence.replies?.colorScheme ?? undefined;
  const ask = useAskColors();
  useEffect(() => onAsk(ask), [onAsk, ask]);
  useEffect(() => onScheme(scheme), [onScheme, scheme]);
  return <span />;
}
