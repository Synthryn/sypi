import type { ReactElement } from "react";
import type { OriginalRef } from "../../runtime/originals.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { testIdKey } from "../../ui/test-id.ts";
import { ORIGINALS_OPEN, originalArgument } from "./argument.ts";

/** The button on a tool card that opens the stored original of the call's output. */
export function OriginalButton({
  original,
  tool,
}: {
  readonly original: OriginalRef;
  /** The tool's name: the stable part of the button's test id. */
  readonly tool: string;
}): ReactElement {
  const { config, actions } = useEnvironment();
  const ui = config.originals;
  if (!ui.showOnCards || ui.cardButton === "" || actions.get(ORIGINALS_OPEN) === undefined) {
    return <></>;
  }
  return (
    <Button
      testId={`tool-original-${testIdKey(tool)}`}
      label={ui.cardButton}
      variant="quiet"
      size="compact"
      iconOnly={false}
      onPress={() => void actions.run(ORIGINALS_OPEN, originalArgument(original))}
    />
  );
}
