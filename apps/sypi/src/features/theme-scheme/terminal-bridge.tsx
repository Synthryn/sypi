import * as sytui from "@synthryn/sytui";
import { useEffect, type ReactElement } from "react";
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

/** Draws nothing; reports the terminal's light or dark background now and whenever it changes. */
export function TerminalSchemeBridge({
  onScheme,
}: {
  readonly onScheme: (scheme: ColorScheme | undefined) => void;
}): ReactElement {
  const scheme = useTerminalScheme();
  useEffect(() => onScheme(scheme), [onScheme, scheme]);
  return <span />;
}
