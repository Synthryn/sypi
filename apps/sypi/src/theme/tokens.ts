/** The design-system vocabulary of a theme: colour, type, spacing, radius, elevation, motion, icons. */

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
  "success",
  "warning",
  "danger",
  "info",
  "successSoft",
  "warningSoft",
  "dangerSoft",
  "infoSoft",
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

export type Density = "comfortable" | "compact";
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

/** Tailwind padding/gap steps per density. */
export interface SpacingSet {
  readonly gap: string;
  readonly pad: string;
  readonly padCard: string;
}

export interface Radius {
  readonly control: string;
  readonly card: string;
  readonly dialog: string;
  /** Chips, badges and round icon buttons. */
  readonly pill: string;
}

export interface Elevation {
  readonly card: string;
  readonly popover: string;
  readonly modal: string;
}

/** Milliseconds; 0 disables the transition. */
export interface Motion {
  readonly message: number;
  readonly card: number;
  readonly popover: number;
  readonly drawer: number;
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
  readonly typography: Typography;
  readonly spacing: Readonly<Record<Density, SpacingSet>>;
  readonly radius: Radius;
  readonly elevation: Elevation;
  readonly motion: Motion;
  readonly icons: Readonly<Record<IconId, string>>;
}

/** Defaults every theme inherits unless it states otherwise (plan sections 6.2 to 6.5). */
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
    comfortable: { gap: "gap-2", pad: "p-2", padCard: "p-3" },
    compact: { gap: "gap-1", pad: "px-1", padCard: "px-2" },
  },
  radius: {
    control: "rounded-lg",
    card: "rounded-2xl",
    dialog: "rounded-3xl",
    pill: "rounded-full",
  },
  elevation: { card: "shadow-sm", popover: "shadow-lg", modal: "shadow-xl" },
  motion: {
    message: 150,
    card: 180,
    popover: 120,
    drawer: 200,
    micro: 120,
    standard: 220,
    large: 400,
  },
  icons: {
    gem: "\u25C6",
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
    panels: "\u25E7",
    settings: "\u2699",
    close: "\u2715",
    search: "\u2315",
    attach: "+",
    mode: "\u25D0",
    more: "\u2026",
    ...UNICODE_COMMAND_ICONS,
  },
} as const satisfies Pick<
  Theme,
  "typography" | "spacing" | "radius" | "elevation" | "motion" | "icons"
>;
