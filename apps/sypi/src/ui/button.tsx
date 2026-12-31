import {
  createContext,
  useContext,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefCallback,
} from "react";
import { Button as Pressable, type DirectHandle } from "@synthryn/sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { useOnCard } from "./ground.ts";
import { Icon } from "./icon.tsx";
import { Refocus, Reveal } from "./page-focus.ts";
import { px } from "./space.ts";
import { useMetrics } from "./metrics.ts";
import { testIdKey } from "./test-id.ts";
import { INSET_RING, ROW_FOCUS } from "./surfaces.tsx";
import {
  ControlHeight,
  DOUBLE_HEIGHT,
  REGULAR_CONTROL,
  SMALL_CONTROL,
  contentSized,
  withoutFocusColors,
} from "./control-size.ts";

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

/**
 * The resting text colour of a variant, for its words and its icon alike. The icon needs it by name:
 * SyPi's icons follow the theme's icon pack, drawn on a graphics terminal by a `Canvas`, which takes a
 * literal colour and cannot inherit the button's (SyTUI's own `Icon` has no such pack).
 */
const INK: Readonly<Record<ButtonVariant, string>> = {
  primary: "text-on-accent",
  secondary: "text-ink",
  destructive: "text-on-accent",
  quiet: "text-ink",
  cancel: "text-danger",
  close: "text-ink",
};

/** The resting, hover and pressed colours of the variants SyTUI does not have. */
const OWN_COLORS: Readonly<Partial<Record<ButtonVariant, string>>> = {
  cancel:
    "bg-danger-soft data-[hovered]:bg-danger data-[hovered]:text-on-accent data-[pressed]:bg-danger/80 data-[pressed]:text-on-accent",
  close:
    "data-[hovered]:bg-danger data-[hovered]:text-on-accent data-[pressed]:bg-danger/80 data-[pressed]:text-on-accent",
};

const LIBRARY_COLOR = /^(?:data-\[(?:hovered|pressed)\]:)?(?:bg|text)-/u;

/**
 * A variant's colours in place of its base's. The base's are dropped by kind, never by name: SyTUI
 * renames its fills between releases, and a missed name would leave Cancel without its red.
 */
export function recolor(classes: string, variant: ButtonVariant): string {
  // The kit paints its own focus.
  classes = withoutFocusColors(classes);
  // A quiet button has no surface: disabled, its words dim but no muted pill appears out of nowhere.
  if (BASE[variant] === "quiet") classes = classes.replace(/\bdata-\[disabled\]:bg-\S+/u, "");
  const own = OWN_COLORS[variant];
  const dropped = own === undefined ? /^text-/u : LIBRARY_COLOR;
  const kept = classes.split(" ").filter((name) => !dropped.test(name));
  return `${kept.join(" ")} ${INK[variant]} ${own ?? ""}`;
}

/** The colour of a button's icon: its words' colour, through the states that recolour the words. */
export function iconInk(variant: ButtonVariant, disabled: boolean, hovered: boolean): string {
  // Disabled, a filled button greys to the muted pill and its words to ink.
  if (disabled && BASE[variant] !== "quiet") return "text-ink";
  // Cancel and Close turn red under the pointer, their words to the colour that reads on red.
  if (hovered && OWN_COLORS[variant] !== undefined) return "text-on-accent";
  // A quiet icon rests subtle and lights to ink under the pointer, like a ghost button on the web.
  return BASE[variant] === "quiet" && !hovered ? "text-subtle" : INK[variant];
}

// The focus ring inside an accent fill takes the on-accent colour: the theme's ring would vanish.
const SOLID: ReadonlySet<ButtonVariant> = new Set(["primary", "destructive"]);
const SOLID_RING =
  "data-[focus-visible]:ring-2 data-[focus-visible]:ring-inset data-[focus-visible]:ring-on-accent";

const DISABLED: Readonly<Partial<Record<ButtonVariant, string>>> = {
  primary: "data-[disabled]:opacity-60",
  destructive: "data-[disabled]:opacity-50",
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
  /** Only for a button that stands alone: a container gives the height through `ControlHeight`. */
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

/** True inside a page whose own field keeps the focus (Settings): nothing mounted there grabs it. */
export const FocusHeld = createContext(false);

const iconPadding = { compact: px(1), regular: "px-button-x", large: px(3) } as const;

/** The margin that pulls an icon-only button back by its own side padding, so its glyph lines up with the text above it. */
export const ICON_INSET = {
  compact: "-ml-col-1",
  regular: "-ml-col-2",
  large: "-ml-col-3",
} as const;

/**
 * The kit's button: an icon and/or words on a filled or quiet surface, three rows tall by default
 * (never under the minimum tap target on a phone), with hover, pressed, focus and disabled states.
 * Without visible words the label is the accessible name; there is no tooltip (a hover shows nothing
 * a click would not), so a key worth knowing belongs in a visible label or the page's key hints.
 */
export function Button(props: ButtonProps): ReactElement {
  const { config, theme, graphics } = useEnvironment();
  const metrics = useMetrics();
  const { label, icon, className = "" } = props;
  const sunk = useOnCard();
  const focusHeld = useContext(FocusHeld);
  const reveal = useContext(Reveal);
  const refocus = useContext(Refocus);
  const variant = props.variant ?? "secondary";
  // One focus look: an inset ring on pixels, the shared row tint on cells.
  const focus = !graphics ? ROW_FOCUS : SOLID.has(variant) ? SOLID_RING : INSET_RING;
  const words = config.ui.labels;
  // A `lead` mark with `iconOnly` is a glyph button whose glyph is a setting (the toast dismiss).
  const iconOnly =
    props.iconOnly === true ||
    (icon !== undefined &&
      (props.iconOnly ?? (words === "none" || (words === "primary" && variant !== "primary"))));
  const large = iconOnly && config.ui.iconSize === "large";
  const height = useContext(ControlHeight);
  const asked = props.size ?? height;
  const size =
    asked === undefined ? metrics.button : asked === "regular" ? REGULAR_CONTROL : SMALL_CONTROL;
  const drawn = asked !== "row" && (metrics.touch || large) ? REGULAR_CONTROL : size;
  // `ui.iconSize`: compact squeezes an icon-only button to its glyph, regular keeps the button's padding, large adds height and width.
  const side = iconOnly
    ? iconPadding[config.ui.iconSize]
    : drawn === REGULAR_CONTROL
      ? "px-button-x"
      : "px-button-compact-x";
  // A `text-*` class of the caller replaces the variant's own ink.
  const ink = /(?:^|\s)text-[a-z-]+(?=\s|$)/u.test(className);
  const classes = (library = ""): string => {
    // The library's paddings and radius give way to the kit's; its ring colour to `focus`.
    let names = recolor(library, variant)
      .replace(/\bpx-\d+\b/u, side)
      .replace("py-[16px]", "py-button-y")
      .replace(/\brounded(?:-\w+)?(?=\s|$)/u, "rounded-button")
      .replace("data-[focus-visible]:ring-ring", "");
    if (ink) names = names.replace(/(?<=^|\s)text-\S+/gu, "");
    // A secondary button on a card takes the lifted overlay fill, so it shows without turning black.
    if (sunk && variant === "secondary") names = names.replaceAll("bg-secondary", "bg-overlay");
    // A one-row library class would hold a double control at one row.
    if (asked === "double") names = `${contentSized(names)} ${DOUBLE_HEIGHT}`;
    return `${names} ${focus} ${DISABLED[variant] ?? ""}`;
  };
  const content = ({ isHovered }: { readonly isHovered: boolean }): ReactElement => (
    <div className="flex flex-row items-center justify-center gap-2 min-w-0">
      {icon === undefined ? null : (
        <Icon name={icon} className={iconInk(variant, props.disabled === true, isHovered)} />
      )}
      {props.lead === undefined ? null : <span aria-hidden={iconOnly}>{props.lead}</span>}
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
      className={({ defaultClassName }) =>
        `${classes(defaultClassName)} items-center justify-center min-w-[${metrics.minColumns}ch] ${theme.typography.chrome} ${className}`
      }
    >
      {content}
    </Pressable>
  );
}

export function IconButton(props: Omit<ButtonProps, "iconOnly" | "icon"> & { icon: IconId }) {
  return <Button {...props} iconOnly />;
}
