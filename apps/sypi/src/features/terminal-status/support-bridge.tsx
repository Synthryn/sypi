import * as sytui from "@synthryn/sytui";
import { useEffect, type ReactElement } from "react";

/** Asks the terminal whether it keeps OSC 7501 records; one that answers late counts on the next call. */
export type AskStatusSupport = () => Promise<boolean>;

/** The published SyTUI alpha has no such hook yet; without it only the environment decides. */
const useStatusSupport: () => AskStatusSupport | undefined =
  (sytui as { readonly useProgramStatusSupport?: () => AskStatusSupport })
    .useProgramStatusSupport ?? (() => undefined);

function useOptionalSupport(): AskStatusSupport | undefined {
  try {
    return useStatusSupport();
  } catch {
    return undefined; // no running SyTUI app (unit tests)
  }
}

/** Draws nothing; hands the running app's question to code outside React. */
export function SupportBridge({
  onSupport,
}: {
  readonly onSupport: (ask: AskStatusSupport | undefined) => void;
}): ReactElement {
  const ask = useOptionalSupport();
  useEffect(() => onSupport(ask), [ask, onSupport]);
  return <span />;
}
