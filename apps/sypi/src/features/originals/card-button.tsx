import type { ReactElement } from "react";
import type { OriginalRef } from "../../runtime/originals.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { ORIGINALS_OPEN, originalArgument } from "./index.tsx";

/** The button on a tool card that opens the stored original of the call's output. */
export function OriginalButton({ original }: { readonly original: OriginalRef }): ReactElement {
  const { config, theme, actions } = useEnvironment();
  const ui = config.originals;
  if (!ui.showOnCards || ui.cardButton === "" || actions.get(ORIGINALS_OPEN) === undefined) {
    return <></>;
  }
  return (
    <button
      className={`text-accent self-start ${theme.typography.chrome}`}
      onClick={() => void actions.run(ORIGINALS_OPEN, originalArgument(original))}
    >
      {ui.cardButton}
    </button>
  );
}
