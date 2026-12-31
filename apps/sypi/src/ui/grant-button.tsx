import type { ComponentProps, ReactElement } from "react";
import { useEnvironment } from "../theme/context.tsx";
import { Button, type ButtonVariant } from "./button.tsx";

/** Cells a button takes beside its label, at most. */
const PADDING = 4;

/**
 * A button that grants something, on a card with an `AllowGate`, or on a sheet with a `GrantGate`. While words are unread (`rest`)
 * the primary one says that it shows them, and the others are off. It never takes fewer rows then
 * than afterwards: answers that grew as the last words came would push those out of sight.
 */
export function GrantButton({
  rest,
  label,
  primary = true,
  testId,
  variant = primary ? "primary" : "secondary",
  disabled = false,
  autoFocus = false,
  size,
  onPress,
}: {
  readonly rest: boolean;
  readonly label: string;
  readonly primary?: boolean;
  readonly testId?: string;
  readonly variant?: ButtonVariant;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly size?: ComponentProps<typeof Button>["size"];
  readonly onPress: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { showRest } = config.pluginViews;
  const shows = rest && primary;
  const cells = Math.max(label.length, showRest.length) + PADDING;
  return (
    <Button
      {...(testId === undefined ? {} : { testId })}
      label={shows ? showRest : label}
      {...(size === undefined ? {} : { size })}
      variant={variant}
      autoFocus={autoFocus}
      disabled={disabled || (rest && !primary)}
      iconOnly={false}
      className={shows ? `w-[${cells}ch] max-w-full` : "max-w-full"}
      onPress={onPress}
    />
  );
}
