import type { ComponentProps, ReactElement, RefCallback } from "react";
import { Button as Pressable, Tooltip, TooltipTrigger, type DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { useStore } from "../state/store.ts";
import { useMetrics } from "./metrics.ts";
import { testIdKey } from "./test-id.ts";
import { tooltipsReady } from "./tooltips.ts";

export type ButtonVariant = "primary" | "secondary" | "destructive" | "quiet";

export interface ButtonProps {
  /** The words of the button; with no visible words it is still the accessible name and the tooltip. */
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: IconId;
  /** A mark drawn before the words (a checkbox glyph) in a run of its own, so it cannot change the words' font. */
  readonly lead?: string;
  readonly variant?: ButtonVariant;
  /** Regular is three rows, compact one; the default follows `ui.buttonSize` and the window. */
  readonly size?: "regular" | "compact" | undefined;
  /** Draw the icon alone. By default `ui.labels` decides which buttons carry words. */
  readonly iconOnly?: boolean;
  /** The key that does the same, shown in the tooltip. */
  readonly shortcut?: string | undefined;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly autoFocus?: boolean;
  /** Receives the button's node, to move the focus onto it later. */
  readonly handle?: RefCallback<DirectHandle>;
  /** Whether Tab stops here; false for a button whose action has its own key. */
  readonly tabStop?: boolean;
  /** The `data-testid`, `<area>-<thing>[-<key>]`; defaults to `button-<label>`. */
  readonly testId?: string;
  readonly className?: string;
  /** Focus moved onto / off the button (scroll it into view, hold a hover toolbar open). */
  readonly onFocus?: ComponentProps<typeof Pressable>["onFocus"];
  readonly onBlur?: ComponentProps<typeof Pressable>["onBlur"];
}

const iconPadding = { compact: "px-2", regular: "px-4", large: "px-6" } as const;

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
  const large = iconOnly && config.ui.iconSize === "large";
  const size = props.size === undefined ? metrics.button : props.size === "regular" ? "md" : "sm";
  // `ui.iconSize`: compact squeezes an icon-only button to its glyph, regular keeps the button's padding, large adds height and width.
  const pad = iconPadding[config.ui.iconSize];
  const squeeze = (classes: string): string =>
    iconOnly ? classes.replace(/\bpx-\d+\b/u, pad) : classes;
  const body = (
    <Pressable
      aria-label={label}
      data-testid={props.testId ?? `button-${testIdKey(label)}`}
      variant={variant}
      size={metrics.touch || large ? "md" : size}
      isDisabled={props.disabled === true}
      isPending={props.pending === true}
      autoFocus={props.autoFocus === true}
      {...(props.handle === undefined ? {} : { ref: props.handle })}
      excludeFromTabOrder={props.tabStop === false}
      onPress={props.onPress}
      {...(props.onFocus === undefined ? {} : { onFocus: props.onFocus })}
      {...(props.onBlur === undefined ? {} : { onBlur: props.onBlur })}
      className={({ defaultClassName }) =>
        `${fill(squeeze(defaultClassName ?? ""), sunk && variant === "secondary")} items-center justify-center min-w-[${metrics.minColumns}ch] ${theme.typography.chrome} ${className}`
      }
    >
      <div className="flex flex-row items-center justify-center gap-2 min-w-0">
        {icon === undefined ? null : <Icon name={icon} />}
        {props.lead === undefined ? null : <span>{props.lead}</span>}
        {iconOnly ? null : <span className="min-w-0 truncate">{label}</span>}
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
