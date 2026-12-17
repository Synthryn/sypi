import {
  createContext,
  useContext,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefCallback,
} from "react";
import { Button as Pressable, type DirectHandle } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { Refocus, Reveal } from "./page-focus.ts";
import { Capped, fillOf, LESS_ONE_CELL, Rounded, useCellCorners } from "./rounded.tsx";
import { px } from "./space.ts";
import { useMetrics } from "./metrics.ts";
import { testIdKey } from "./test-id.ts";

/**
 * `cancel` is the soft red of a Cancel/Deny; `close` is a quiet round control that turns red on hover
 * (the window-close mark of macOS and Windows). Both draw on SyTUI's `quiet` and `secondary` shapes.
 */
export type ButtonVariant = "primary" | "secondary" | "destructive" | "quiet" | "cancel" | "close";

/** SyTUI's own variant a kit variant is drawn from. */
const BASE: Readonly<Record<ButtonVariant, "primary" | "secondary" | "destructive" | "quiet">> = {
  primary: "primary",
  secondary: "secondary",
  destructive: "destructive",
  quiet: "quiet",
  cancel: "secondary",
  close: "quiet",
};

/** The text colour of a variant's icon, which a graphics terminal draws as pixels and so cannot inherit it. */
const ICON_INK: Readonly<Record<ButtonVariant, string>> = {
  primary: "text-on-accent",
  secondary: "text-ink",
  destructive: "text-on-accent",
  quiet: "text-ink",
  cancel: "text-danger",
  close: "text-ink",
};

/** The colours a kit variant swaps into its base's classes (hover and pressed states included). */
function recolor(classes: string, variant: ButtonVariant): string {
  // A quiet button has no surface: disabled, its words dim but no muted pill appears out of nowhere.
  if (BASE[variant] === "quiet") classes = classes.replace(/\bdata-\[disabled\]:bg-\S+/u, "");
  if (variant === "cancel")
    return classes
      .replaceAll(
        "data-[hovered]:bg-secondary/80",
        "data-[hovered]:bg-danger data-[hovered]:text-on-accent",
      )
      .replaceAll(
        "data-[pressed]:bg-secondary/60",
        "data-[pressed]:bg-danger/80 data-[pressed]:text-on-accent",
      )
      .replaceAll("data-[hovered]:text-secondary-foreground", "")
      .replaceAll("data-[pressed]:text-secondary-foreground", "")
      .replace("bg-secondary text-secondary-foreground", "bg-danger-soft text-danger");
  if (variant === "close")
    return classes
      .replace(
        "data-[hovered]:bg-secondary",
        "data-[hovered]:bg-danger data-[hovered]:text-on-accent",
      )
      .replace(
        "data-[pressed]:bg-muted",
        "data-[pressed]:bg-danger/80 data-[pressed]:text-on-accent",
      );
  return classes;
}

/**
 * The fill of a focused button, on top of its variant's. SyTUI's focus ring draws only on pixels, so
 * the focus shows as a tint on both routes: a deeper shade of a solid button, the selection tint
 * under a quiet or neutral one (text colours stay readable on it), red for a Cancel.
 */
const FOCUS: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "data-[focus-visible]:bg-[color-mix(in_srgb,var(--color-primary)_70%,var(--color-surface))]",
  secondary: "data-[focus-visible]:bg-selected",
  destructive:
    "data-[focus-visible]:bg-[color-mix(in_srgb,var(--color-destructive)_70%,var(--color-surface))]",
  quiet: "data-[focus-visible]:bg-selected",
  cancel: "data-[focus-visible]:bg-danger data-[focus-visible]:text-on-accent",
  close: "data-[focus-visible]:bg-selected",
};

export interface ButtonProps {
  /** The words of the button; with no visible words it is still the accessible name. */
  readonly label: string;
  readonly onPress: () => void;
  readonly icon?: IconId;
  /** A mark drawn before the words (a checkbox glyph) in a run of its own, so it cannot change the words' font. */
  readonly lead?: string;
  /** Drawn after the words inside the button (a key cap), part of what a press hits. */
  readonly trailing?: ReactNode;
  readonly variant?: ButtonVariant;
  /** Regular is three rows, compact one; the default follows `ui.buttonSize` and the window. */
  readonly size?: "regular" | "compact" | undefined;
  /** Draw the icon alone. By default `ui.labels` decides which buttons carry words. */
  readonly iconOnly?: boolean;
  readonly disabled?: boolean;
  readonly pending?: boolean;
  readonly autoFocus?: boolean;
  /** Receives the button's node, to move the focus onto it later. */
  readonly handle?: RefCallback<DirectHandle>;
  /** After the press, give the focus back to the page's key field (`Refocus`), so keys keep working after a click. */
  readonly refocus?: boolean;
  /** Whether Tab stops here; false for a button whose action has its own key. */
  readonly tabStop?: boolean;
  /** The `data-testid`, `<area>-<thing>[-<key>]`; defaults to `button-<label>`. */
  readonly testId?: string;
  readonly className?: string;
  /** Focus moved onto / off the button (scroll it into view, hold a hover toolbar open). */
  readonly onFocus?: ComponentProps<typeof Pressable>["onFocus"];
  readonly onBlur?: ComponentProps<typeof Pressable>["onBlur"];
}

/** Buttons take the theme's button radius (a pill by default): SyTUI draws the corners in its raster route and ignores them in cells. */
const rounded = (classes: string): string =>
  classes.replace(/\brounded(?:-\w+)?(?=\s|$)/u, "rounded-button");

/** True inside a page whose own field keeps the focus (Settings): nothing mounted there grabs it. */
export const FocusHeld = createContext(false);

/** Side padding of an icon-only button by `ui.iconSize`: the glyph's own, a button's, wider. */
const iconPadding = { compact: px(1), regular: "px-button-x", large: px(3) } as const;

/** The side and vertical padding SyTUI's size classes carry, as the theme's button tokens. */
const padded = (classes: string, side: string): string =>
  classes.replace(/\bpx-\d+\b/u, side).replace("py-[16px]", "py-button-y");

/** A secondary button on a card keeps its hover and pressed shades but takes the lifted overlay fill, so it shows without turning black. */
const fill = (classes: string, sunk: boolean): string =>
  sunk ? classes.replaceAll("bg-secondary", "bg-overlay") : classes;

/** A button state's own utilities are kept off a cell-route button: its fill box draws them. */
const FILL_TOKEN =
  /^(?:data-\[(?:hovered|pressed|focus-visible|disabled|pending)\]:)?bg-|^rounded-button$|^py-button-y$/u;

/**
 * The kit's button: an icon and/or words on a filled or quiet surface, three rows tall by default
 * (never under the minimum tap target on a phone), with hover, pressed, focus and disabled states.
 * Without visible words the label is the accessible name; there is no tooltip (a hover shows nothing
 * a click would not), so a key worth knowing belongs in a visible label or the page's key hints.
 */
export function Button(props: ButtonProps): ReactElement {
  const { config, theme } = useEnvironment();
  const metrics = useMetrics();
  const { label, icon, className = "" } = props;
  const sunk = useOnCard();
  const focusHeld = useContext(FocusHeld);
  const reveal = useContext(Reveal);
  const refocus = useContext(Refocus);
  const variant = props.variant ?? "secondary";
  const words = config.ui.labels;
  // A `lead` mark with `iconOnly` is a glyph button whose glyph is a setting (the toast dismiss).
  const iconOnly =
    props.iconOnly === true ||
    (icon !== undefined &&
      (props.iconOnly ?? (words === "none" || (words === "primary" && variant !== "primary"))));
  const large = iconOnly && config.ui.iconSize === "large";
  const size = props.size === undefined ? metrics.button : props.size === "regular" ? "md" : "sm";
  const drawn = metrics.touch || large ? "md" : size;
  // `ui.iconSize`: compact squeezes an icon-only button to its glyph, regular keeps the button's padding, large adds height and width.
  const side = iconOnly
    ? iconPadding[config.ui.iconSize]
    : drawn === "md"
      ? "px-button-x"
      : "px-button-compact-x";
  const squeeze = (classes: string): string => padded(classes, side);
  // On cells SyTUI draws a filled box square: the fill moves onto a box inside the button that draws
  // its corners (a border on a regular button, round caps on a compact one) in place of its padding.
  const cells = useCellCorners();
  // A `text-*` class of the caller replaces the variant's own ink.
  const ink = /(?:^|\s)text-[a-z-]+(?=\s|$)/u.test(className);
  const classes = (defaultClassName: string | undefined): string =>
    fill(
      rounded(
        `${recolor(squeeze(ink ? (defaultClassName ?? "").replace(/(?<=^|\s)text-\S+/gu, "") : (defaultClassName ?? "")), variant)} ${FOCUS[variant]}`,
      ),
      sunk && variant === "secondary",
    );
  // SyTUI resolves `className` before `children` with the same state: the class pass records the
  // state's fill for the fill box to draw.
  let stateFillNow = "";
  const content = (
    <div className="flex flex-row items-center justify-center gap-2 min-w-0">
      {icon === undefined ? null : <Icon name={icon} className={ICON_INK[variant]} />}
      {props.lead === undefined ? null : <span>{props.lead}</span>}
      {iconOnly ? null : <span className="min-w-0 truncate">{label}</span>}
      {iconOnly ? null : props.trailing}
    </div>
  );
  return (
    <Pressable
      aria-label={label}
      data-testid={props.testId ?? `button-${testIdKey(label)}`}
      variant={BASE[variant]}
      size={drawn}
      isDisabled={props.disabled === true}
      isPending={props.pending === true}
      autoFocus={props.autoFocus === true && !focusHeld}
      {...(props.handle === undefined ? {} : { ref: props.handle })}
      excludeFromTabOrder={props.tabStop === false}
      onPress={() => {
        props.onPress();
        if (props.refocus === true) refocus();
      }}
      onFocus={(event) => {
        reveal(event.target);
        props.onFocus?.(event);
      }}
      {...(props.onBlur === undefined ? {} : { onBlur: props.onBlur })}
      className={({ defaultClassName, ...state }) => {
        let own = classes(defaultClassName);
        if (cells) {
          const tokens = own.split(/\s+/u);
          stateFillNow = fillOf(tokens, state);
          own = tokens.filter((token) => token !== side && !FILL_TOKEN.test(token)).join(" ");
        }
        return `${own} items-center justify-center min-w-[${metrics.minColumns}ch] ${theme.typography.chrome} ${className}`;
      }}
    >
      {cells
        ? () =>
            drawn === "sm" ? (
              <Capped
                fill={stateFillNow}
                radius=""
                pad={side}
                capPad={LESS_ONE_CELL[side] ?? side}
                className="flex flex-row items-center justify-center min-w-0"
              >
                {content}
              </Capped>
            ) : (
              <Rounded
                fill={stateFillNow}
                radius="rounded-button"
                pad={`${side} py-button-y`}
                cellPad={LESS_ONE_CELL[side] ?? side}
                frame="flex-auto"
                className="flex flex-row items-center justify-center min-w-0"
              >
                {content}
              </Rounded>
            )
        : content}
    </Pressable>
  );
}

/** A button that is only its icon; the label names it for assistive tools. */
export function IconButton(props: Omit<ButtonProps, "iconOnly" | "icon"> & { icon: IconId }) {
  return <Button {...props} iconOnly />;
}
