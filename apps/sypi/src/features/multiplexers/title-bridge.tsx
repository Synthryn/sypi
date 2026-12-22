import { useEffect, type ReactElement } from "react";
import { useTerminalTitle, type SytuiTerminalTitle } from "@synthryn/sytui";

function useOptionalTitle(): SytuiTerminalTitle | undefined {
  try {
    return useTerminalTitle();
  } catch {
    return undefined; // no running SyTUI app (unit tests)
  }
}

/** Draws nothing; hands the terminal's title call to code outside React once it exists. */
export function TitleBridge({
  onTitle,
}: {
  readonly onTitle: (title: SytuiTerminalTitle | undefined) => void;
}): ReactElement {
  const title = useOptionalTitle();
  useEffect(() => onTitle(title), [onTitle, title]);
  return <span />;
}
