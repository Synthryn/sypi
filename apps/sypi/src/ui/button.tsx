import type { ComponentProps, ReactElement } from "react";
import { Button as Pressable, Tooltip, TooltipTrigger } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { useStore } from "../state/store.ts";
import { useMetrics } from "./metrics.ts";
import { tooltipsReady } from "./tooltips.ts";

export type ButtonVariant = "primary" | "secondary" | "destructive" | "quiet";

export interface ButtonProps {
  /** The words of the button; with no visible words it is still the accessible name and the tooltip. */
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: IconId;
  readonly variant?: ButtonVariant;
  /** Regular is three rows, compact one; the default follows `ui.buttonSize` and the window. */
  readonly size?: "regular" | "compact";
  /** Draw the icon alone. By default `ui.labels` decides which buttons carry words. */
  readonly iconOnly?: boolean;
  /** The key that does the same, shown in the tooltip. */
  readonly shortcut?: string | undefined;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly autoFocus?: boolean;
  /** Whether Tab stops here; false for a button whose action has its own key. */
  readonly tabStop?: boolean;
  readonly className?: string;
  /** Focus moved onto / off the button (scroll it into view, hold a hover toolbar open). */
  readonly onFocus?: ComponentProps<typeof Pressable>["onFocus"];
  readonly onBlur?: ComponentProps<typeof Pressable>["onBlur"];
}

/** A secondary button on a card keeps its hover and pressed shades but takes the canvas fill, so it shows. */
const fill = (classes: string, sunk: boolean): string =>
  sunk ? classes.replaceAll("bg-secondary", "bg-canvas") : classes;

/**
 * The kit's button: an icon and/or words on a filled or quiet surface, three rows tall by default
 * (never under the minimum tap target on a phone), with hover, pressed, focus and disabled states.
 * Without visible words the label is the accessible name and a tooltip names the action.
 */
export function Button(props: ButtonProps): ReactElement {
  const { config, theme } = useEnvironment();
  const metrics = useMetrics();
  const tooltips = useStore(tooltipsReady, (ready) => ready);
  const { label, icon, shortcut, className = "" } = props;
  const sunk = useOnCard();
  const variant = props.variant ?? "secondary";
  const words = config.ui.labels;
  const iconOnly =
    icon !== undefined &&
    (props.iconOnly ?? (words === "none" || (words === "primary" && variant !== "primary")));
  const size = props.size === undefined ? metrics.button : props.size === "regular" ? "md" : "sm";
  const body = (
    <Pressable
      aria-label={label}
      variant={variant}
      size={metrics.touch ? "md" : size}
      isDisabled={props.disabled === true}
      isPending={props.pending === true}
      autoFocus={props.autoFocus === true}
      excludeFromTabOrder={props.tabStop === false}
      onPress={props.onPress}
      {...(props.onFocus === undefined ? {} : { onFocus: props.onFocus })}
      {...(props.onBlur === undefined ? {} : { onBlur: props.onBlur })}
      className={({ defaultClassName }) =>
        `${fill(iconOnly ? (defaultClassName ?? "").replace("px-4", "px-2") : (defaultClassName ?? ""), sunk && variant === "secondary")} items-center justify-center min-w-[${metrics.minColumns}ch] ${theme.typography.chrome} ${className}`
      }
    >
      <div className="flex flex-row items-center justify-center gap-2">
        {icon === undefined ? null : <Icon name={icon} />}
        {iconOnly ? null : <span>{label}</span>}
      </div>
    </Pressable>
  );
  if (!iconOnly || !tooltips) return body;
  return (
    <TooltipTrigger>
      {body}
      <Tooltip
        className={`bg-raised text-ink px-2 ${theme.radius.control} ${theme.typography.footnote}`}
      >
        {shortcut === undefined ? label : `${label}  ${shortcut}`}
      </Tooltip>
    </TooltipTrigger>
  );
}

/** A button that is only its icon; the label names it for assistive tools and the tooltip. */
export function IconButton(props: Omit<ButtonProps, "iconOnly" | "icon"> & { icon: IconId }) {
  return <Button {...props} iconOnly />;
}
