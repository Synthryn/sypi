import { COMMAND_ICON_IDS, UNICODE_COMMAND_ICONS } from "./icons/command-icons.ts";

export const COLOR_ROLES = [
  "canvas",
  "surface",
  "raised",
  "overlay",
  "ink",
  "subtle",
  "border",
  "accent",
  "onAccent",
  "selected",
  "focus",
  "mist",
  "scrim",
  "placeholder",
  "success",
  "warning",
  "danger",
  "info",
  "successSoft",
  "warningSoft",
  "dangerSoft",
  "infoSoft",
  "borderSolid",
  "subtleLow",
  "inkDim",
  "subtleDim",
  "accentDim",
  "successDim",
  "warningDim",
  "dangerDim",
  "infoDim",
] as const;
export type ColorRole = (typeof COLOR_ROLES)[number];

export const ICON_IDS = [
  "gem",
  "session",
  "user",
  "assistant",
  "tool",
  "success",
  "warning",
  "danger",
  "info",
  "prompt",
  "send",
  "stop",
  "menu",
  "panels",
  "settings",
  "close",
  "search",
  "attach",
  "mode",
  "more",
  ...COMMAND_ICON_IDS,
] as const;
export type IconId = (typeof ICON_IDS)[number];

export type Density = "comfortable" | "default" | "compact";
export type ColorScheme = "dark" | "light";

/** Tailwind class names per text role; the cell route keeps hierarchy through weight and colour. */
export interface Typography {
  readonly chrome: string;
  readonly body: string;
  readonly title: string;
  readonly strong: string;
  readonly mono: string;
  /** Section names, secondary information, hints and timestamps, and tiny badges. */
  readonly headline: string;
  readonly callout: string;
  readonly footnote: string;
  readonly caption: string;
}

interface SpacingSet {
  readonly gap: string;
  readonly pad: string;
  readonly padCard: string;
  /** Height classes of a navigable list row (sessions, airy palette), per route. */
  readonly rowNav: string;
  /** Height classes of a popup list row (completions). */
  readonly rowMenu: string;
  /** Height classes of a block control such as New session. */
  readonly controlRows: string;
}

/**
 * Corner radii as CSS lengths. Each becomes a `--radius-*` variable of SyTUI's `@theme`, so
 * components write `rounded-control`, `rounded-card`... and never a literal size. Which kind takes
 * which (one rule; a theme restyles the token, not the component):
 * - `dialog`: modal sheets, the composer, the tour card: what floats over or anchors the page.
 * - `card`: panels, cards, toasts, popovers and menus, message bubbles, the settings groups.
 * - `control`: buttons, text and search fields, list rows and the selection highlight, segmented
 *   tabs, and any block that sits inside a card or bubble (tool cards, code blocks, result blocks).
 * - `sm`: compact inline frames, badges and small nested inlays.
 * - `pill`: chips, status badges, tags, key caps, round icon buttons.
 * Nesting: an inner block never takes a larger radius than its container (a card in a card is a
 * `control`); pills are capsules and exempt. Colour follows the same idea: focus is `ring`, the
 * selection highlight is `selected`, chip tones come from `TONE` in `ui/surfaces.tsx`.
 */
export interface Radius {
  readonly sm: string;
  readonly control: string;
  readonly card: string;
  readonly dialog: string;
  readonly pill: string;
}

export const RADIUS_KEYS = [
  "sm",
  "control",
  "card",
  "dialog",
  "pill",
] as const satisfies readonly (keyof Radius)[];

/**
 * The radius each component kind takes (`rounded-button`, `rounded-field`...). They alias the base
 * radii (see `componentRadiusDefaults`), so changing `radius.control` restyles every field, row and
 * nested block at once; a theme may still state one to split a kind off its base token.
 */
export interface ComponentRadius {
  readonly button: string;
  readonly chip: string;
  readonly tooltip: string;
  readonly field: string;
  readonly row: string;
  /** A block inside a card or bubble: tool card, code block, result block. */
  readonly block: string;
  readonly bubble: string;
}

export const COMPONENT_RADIUS_KEYS = [
  "button",
  "chip",
  "tooltip",
  "field",
  "row",
  "block",
  "bubble",
] as const satisfies readonly (keyof ComponentRadius)[];

export function componentRadiusDefaults(radius: Radius): ComponentRadius {
  return {
    button: radius.control,
    chip: radius.pill,
    tooltip: radius.pill,
    field: radius.control,
    row: radius.control,
    block: radius.control,
    bubble: radius.card,
  };
}

/**
 * The spacing scale as CSS lengths: columns 1 to 4 (a column is `0.5rem`) and rows 1 to 2 (a row is
 * `1rem`). Each becomes `--spacing-col-N` / `--spacing-row-N`, so views write `px-col-2`, `gap-col-1`,
 * `py-row-1` through `ui/space.ts` and never a number of their own.
 */
export interface Space {
  readonly col1: string;
  readonly col2: string;
  readonly col3: string;
  readonly col4: string;
  readonly row1: string;
  readonly row2: string;
}

export const SPACE_KEYS = [
  "col1",
  "col2",
  "col3",
  "col4",
  "row1",
  "row2",
] as const satisfies readonly (keyof Space)[];

/**
 * The padding each control kind takes (`px-button-x`, `px-chip-x`, `py-field-y`...). They alias the
 * scale (see `componentSpaceDefaults`), so changing `space.col2` resizes every regular button, and
 * a theme may still state one to split a kind off the scale.
 */
export interface ComponentSpace {
  /** Side padding of a button: the regular (three row) one and the compact one share it, so only the height differs. */
  readonly buttonX: string;
  readonly buttonCompactX: string;
  /** Rows of padding above and below a regular button's words. */
  readonly buttonY: string;
  readonly chipX: string;
  /** Padding inside a text or search field. */
  readonly fieldX: string;
  readonly fieldY: string;
  /** Height of a labelled text box: its bordered frame, not the one row of text inside. */
  readonly fieldHeight: string;
  /** Cells kept for the actions at the end of a Zen queue row, so they line up whatever the message length. */
  readonly queueActions: string;
}

export const COMPONENT_SPACE_KEYS = [
  "buttonX",
  "buttonCompactX",
  "buttonY",
  "chipX",
  "fieldX",
  "fieldY",
  "fieldHeight",
  "queueActions",
] as const satisfies readonly (keyof ComponentSpace)[];

export function componentSpaceDefaults(space: Space): ComponentSpace {
  return {
    buttonX: space.col2,
    buttonCompactX: space.col2,
    buttonY: space.row1,
    chipX: space.col1,
    fieldX: space.col1,
    fieldY: space.row1,
    fieldHeight: "3rem",
    queueActions: "48ch",
  };
}

/**
 * Width of a modal (`w-modal-full`) on a phone or narrow window; a dialog elsewhere is exactly the
 * columns it asks for. A length in `ch` (a cell), or `%`.
 */
export interface Modal {
  readonly full: string;
}

export const MODAL_KEYS = ["full"] as const satisfies readonly (keyof Modal)[];

interface Elevation {
  readonly card: string;
  readonly popover: string;
  readonly modal: string;
}

/** Milliseconds; 0 disables the transition. */
interface Motion {
  /** The three durations every transition picks from: a press, a panel, a page. */
  readonly micro: number;
  readonly standard: number;
  readonly large: number;
}

/** The authored form of a theme. A theme that `extends` another only states what differs. */
export interface ThemeSpec {
  readonly id: string;
  readonly name: string;
  readonly extends?: string;
  readonly scheme?: ColorScheme;
  /** Authored roles; derived roles (`raised`, `ink`, `subtle`, semantic colours...) may be omitted. */
  readonly colors?: Partial<Record<ColorRole, string>>;
  readonly typography?: Partial<Typography>;
  readonly spacing?: Partial<Record<Density, Partial<SpacingSet>>>;
  readonly radius?: Partial<Radius>;
  readonly componentRadius?: Partial<ComponentRadius>;
  readonly space?: Partial<Space>;
  readonly componentSpace?: Partial<ComponentSpace>;
  readonly modal?: Partial<Modal>;
  readonly elevation?: Partial<Elevation>;
  readonly motion?: Partial<Motion>;
  readonly icons?: Partial<Record<IconId, string>>;
}

/** A theme with every token present. */
export interface Theme {
  readonly id: string;
  readonly name: string;
  readonly scheme: ColorScheme;
  readonly colors: Readonly<Record<ColorRole, string>>;
  /** `footnoteSize` and `captionSize` are those tokens without their colour, for text that has its own. */
  readonly typography: Typography & { readonly footnoteSize: string; readonly captionSize: string };
  /** `padCardX` is the sideways part of `padCard`, for a box whose vertical padding is a setting. */
  readonly spacing: Readonly<Record<Density, SpacingSet & { readonly padCardX: string }>>;
  readonly radius: Radius;
  readonly componentRadius: ComponentRadius;
  readonly space: Space;
  readonly componentSpace: ComponentSpace;
  readonly modal: Modal;
  readonly elevation: Elevation;
  readonly motion: Motion;
  readonly icons: Readonly<Record<IconId, string>>;
}

export const BASE_DESIGN = {
  typography: {
    chrome: "text-sm",
    body: "text-base",
    title: "text-xl",
    strong: "font-semibold",
    mono: "font-mono",
    headline: "text-lg font-semibold",
    callout: "text-base text-subtle",
    footnote: "text-sm text-subtle",
    caption: "text-xs text-subtle",
  },
  spacing: {
    comfortable: {
      gap: "gap-2",
      pad: "p-2",
      padCard: "p-3",
      rowNav: "min-h-[2rem]",
      rowMenu: "pixel:min-h-[2rem]",
      controlRows: "cell:min-h-[3rem] pixel:min-h-[2rem]",
    },
    default: {
      gap: "gap-2",
      pad: "p-2",
      padCard: "px-col-2 py-row-1",
      rowNav: "cell:min-h-[1rem] pixel:min-h-[2rem]",
      rowMenu: "pixel:min-h-[2rem]",
      controlRows: "cell:min-h-[1rem] pixel:min-h-[2rem]",
    },
    compact: {
      gap: "gap-x-1 gap-y-0",
      pad: "px-1",
      padCard: "px-2",
      rowNav: "min-h-[1rem]",
      rowMenu: "min-h-[1rem]",
      controlRows: "min-h-[1rem]",
    },
  },
  radius: {
    sm: "0.25rem",
    control: "0.5rem",
    card: "0.75rem",
    dialog: "1.25rem",
    pill: "9999px",
  },
  space: {
    col1: "0.5rem",
    col2: "1rem",
    col3: "1.5rem",
    col4: "2rem",
    row1: "1rem",
    row2: "2rem",
  },
  modal: { full: "100%" },
  elevation: { card: "shadow-sm", popover: "shadow-lg", modal: "shadow-xl" },
  motion: {
    micro: 120,
    standard: 220,
    large: 400,
  },
  icons: {
    gem: "\u25C7",
    session: "\u25CB",
    user: "\u203A",
    assistant: "\u25C7",
    tool: "\u25B8",
    success: "\u2713",
    warning: "\u25B2",
    danger: "\u2717",
    info: "i",
    prompt: "\u276F",
    send: "\u2191",
    stop: "\u25A0",
    menu: "\u2630",
    panels: "\u25EB",
    settings: "\u2699",
    close: "\u2715",
    search: "\u2315",
    attach: "\u2295",
    mode: "\u25D0",
    more: "\u2026",
    ...UNICODE_COMMAND_ICONS,
  },
} as const satisfies Pick<
  Theme,
  "radius" | "space" | "modal" | "elevation" | "motion" | "icons"
> & {
  readonly typography: Typography;
  readonly spacing: Readonly<Record<Density, SpacingSet>>;
};
