import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { pillText } from "./jump.ts";

/**
 * The floating "jump to live" pill: a down-arrow icon, its label and, when messages arrived below, how many.
 * It is the primary fill alone: a shadow draws as a dark bar under it on the cell route.
 */
export function JumpPill({
  unread,
  onPress,
}: {
  readonly unread: number;
  readonly onPress: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  return (
    <div className="absolute bottom-4 right-3 z-10 flex flex-row">
      <Button
        testId="transcript-jump"
        variant="primary"
        size="compact"
        icon="chevronDown"
        iconOnly={false}
        className="shrink-0"
        label={pillText(config.transcript.jumpLabel, unread)}
        onPress={onPress}
      />
    </div>
  );
}
