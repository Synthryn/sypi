import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { pillText } from "./jump.ts";

/** The floating "jump to live" pill: a down-arrow icon, its label and, when messages arrived below, how many. */
export function JumpPill({
  unread,
  onPress,
}: {
  readonly unread: number;
  readonly onPress: () => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <Button
      testId="transcript-jump"
      variant="primary"
      size="compact"
      icon="chevronDown"
      iconOnly={false}
      className={`absolute bottom-4 right-3 z-10 shrink-0 ${theme.elevation.popover}`}
      label={pillText(config.transcript.jumpLabel, unread)}
      onPress={onPress}
    />
  );
}
