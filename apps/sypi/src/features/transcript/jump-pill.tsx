import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Icon } from "../../ui/icon.tsx";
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
    <button
      data-testid={"transcript-jump"}
      className={`absolute bottom-4 right-3 z-10 flex flex-row items-center gap-1 px-4 shrink-0 bg-accent text-on-accent font-semibold data-[hovered]:bg-accent/85 ${theme.radius.pill} ${theme.typography.chrome} ${theme.elevation.popover}`}
      onClick={onPress}
    >
      <Icon name="chevronDown" />
      <span>{pillText(config.transcript.jumpLabel, unread)}</span>
    </button>
  );
}
