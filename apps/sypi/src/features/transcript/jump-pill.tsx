import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { buttonClass } from "../ui.tsx";
import { pillText } from "./jump.ts";

/** The floating "jump to live" pill: its label and, when messages arrived below, how many. */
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
      className={`absolute bottom-4 right-3 z-10 ${buttonClass("primary", theme.radius.control)} ${theme.typography.body} ${theme.elevation.popover}`}
      onClick={onPress}
    >
      {pillText(config.transcript.jumpLabel, unread)}
    </button>
  );
}
