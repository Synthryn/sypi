import type { ReactElement } from "react";
import type { OriginalRef } from "../../runtime/originals.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ORIGINALS_OPEN, originalArgument } from "./argument.ts";

/** The button on a tool card that opens the stored original of the call's output. */
export function OriginalButton({ original }: { readonly original: OriginalRef }): ReactElement {
  const { config, actions } = useEnvironment();
  const ui = config.originals;
  if (!ui.showOnCards || ui.cardButton === "" || actions.get(ORIGINALS_OPEN) === undefined) {
    return <></>;
  }
  return (
    <Button
      label={ui.cardButton}
      variant="quiet"
      size="compact"
      iconOnly={false}
      onPress={() => void actions.run(ORIGINALS_OPEN, originalArgument(original))}
    />
  );
}
