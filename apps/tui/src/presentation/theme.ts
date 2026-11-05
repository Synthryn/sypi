import { withUIThemeGlyphs } from "@sytui/ui";
import { defineTheme, type SytuiTheme } from "sytui";
import type { PresentationPalette } from "./select.ts";

interface DesignPalette {
  readonly mode: "dark" | "light";
  readonly canvas: string;
  readonly surface: string;
  readonly accent: string;
  readonly focus: string;
  readonly text: string;
  readonly muted: string;
  readonly line: string;
  readonly hover: string;
  readonly positive: string;
  readonly negative: string;
  readonly code: string;
  /** Reference `.ghostty-window --role-*`; Minimal markers, header and rule use `roleUser`. */
  readonly roleUser: string;
  readonly roleAssistant: string;
  readonly roleTool: string;
  readonly roleError: string;
  /** Minimal's own canvas; themes without one use their `canvas`. */
  readonly canvasMinimal?: string;
}

const DARK = {
  mode: "dark",
  text: "ecebe8",
  muted: "a2a2ab",
  line: "3b3b3d",
  hover: "2b2b2e",
  positive: "70d58c",
  negative: "ed7b7b",
  code: "202020",
  roleUser: "7dc7ff",
  roleAssistant: "c2a2ff",
  roleTool: "efc47c",
  roleError: "ff9292",
} as const;

/** The Synthryn design themes, shared with the SyPi design lab reference. */
export const DESIGN_THEMES = {
  synthryn: {
    ...DARK,
    canvas: "191919",
    surface: "232323",
    accent: "f16a46",
    focus: "a6a0f5",
    canvasMinimal: "10131a",
  },
  paper: {
    mode: "light",
    canvas: "f5f2ec",
    surface: "fffdfa",
    accent: "b8482b",
    focus: "6659b8",
    text: "282a30",
    muted: "74737b",
    line: "d6d1c9",
    hover: "e9e4dc",
    positive: "267142",
    negative: "b63d46",
    code: "eeebe5",
    roleUser: "155e91",
    roleAssistant: "7041a7",
    roleTool: "805015",
    roleError: "ad2634",
  },
  midnight: {
    ...DARK,
    canvas: "191b22",
    surface: "222630",
    accent: "625ac5",
    focus: "a6afbe",
    line: "303c50",
    hover: "243046",
    code: "17202e",
  },
  mono: {
    ...DARK,
    canvas: "151515",
    surface: "252525",
    accent: "dedede",
    focus: "bfbfbf",
    text: "ececec",
    muted: "a2a2a2",
    line: "3b3b3b",
    hover: "2b2b2b",
    positive: "d0d0d0",
    negative: "ffffff",
    code: "202020",
    roleUser: "eeeeee",
    roleAssistant: "cccccc",
    roleTool: "bbbbbb",
    roleError: "ffffff",
  },
  forest: {
    ...DARK,
    canvas: "18211d",
    surface: "202d25",
    accent: "d4a06b",
    focus: "a9cc9f",
    text: "e6eee6",
    muted: "a7b7aa",
    line: "3d5244",
    hover: "2b3a2f",
    code: "1e2a23",
  },
  ember: {
    ...DARK,
    canvas: "211b19",
    surface: "2d2521",
    accent: "efa77a",
    focus: "dfb597",
    text: "f0e7e0",
    muted: "bbae9f",
    line: "51423b",
    hover: "392d26",
    code: "2a221e",
  },
  slate: {
    ...DARK,
    canvas: "161c24",
    surface: "202b37",
    accent: "82b9c9",
    focus: "b4c8e3",
    text: "e4ebf3",
    muted: "a2b4c5",
    line: "3c4c5e",
    hover: "293747",
    code: "1b2530",
  },
} as const satisfies Record<string, DesignPalette>;

export type DesignThemeId = keyof typeof DESIGN_THEMES;

const color = (hex: string) => `truecolor:${hex}`;

/**
 * The warm gradient the Full workspace no longer paints; only Onboarding and the approval header
 * still use it until their slice drops it.
 */
export const BRAND_GRADIENT_CLASS = "bg-gradient-to-r from-orange-500 via-orange-400 to-amber-300";

/** `top` over `base` at `ratio` (0..1), as six hex digits. */
function blend(top: string, base: string, ratio: number): string {
  let out = "";
  for (const offset of [0, 2, 4]) {
    const over = Number.parseInt(top.slice(offset, offset + 2), 16);
    const under = Number.parseInt(base.slice(offset, offset + 2), 16);
    out += Math.round(under + (over - under) * ratio)
      .toString(16)
      .padStart(2, "0");
  }
  return out;
}

export interface SypiThemeVariant {
  /** `high` raises border and muted text contrast (reference `data-contrast=High`). */
  readonly contrast?: "normal" | "high";
  /** `compact` drops card/field/chip padding and gaps (reference `Density Compact`). */
  readonly density?: "comfortable" | "compact";
}

/** Build the SyTUI theme for one design palette; catalogue glyphs and recipes are retained. */
export function sypiTheme(
  id: DesignThemeId = "synthryn",
  variant: SypiThemeVariant = {},
): SytuiTheme {
  const palette: DesignPalette = DESIGN_THEMES[id];
  const light = palette.mode === "light";
  const high = variant.contrast === "high";
  const compact = variant.density === "compact";
  const pad = compact ? "px-0" : "px-1";
  const tint = light ? 0.12 : 0.18;
  return withUIThemeGlyphs(
    defineTheme({
      id: `sypi-${id}${high ? "-high" : ""}${compact ? "-compact" : ""}`,
      mode: palette.mode,
      colorDepth: "truecolor",
      tokens: {
        canvas: color(palette.canvas),
        surface: color(palette.surface),
        raised: color(palette.hover),
        code: color(palette.code),
        text: color(palette.text),
        heading: color(light ? "111111" : "ffffff"),
        muted: color(high ? (light ? "4a4550" : "c6c6ce") : palette.muted),
        brand: color(palette.accent),
        onbrand: color("171717"),
        focus: color(palette.focus),
        selection: color(palette.hover),
        border: color(high ? "777777" : palette.line),
        success: color(palette.positive),
        warning: color(light ? "8a5a00" : "e5b567"),
        danger: color(palette.negative),
        "role-user": color(palette.roleUser),
        "role-assistant": color(palette.roleAssistant),
        "role-tool": color(palette.roleTool),
        "role-error": color(palette.roleError),
        "diff-add-bg": color(blend(palette.positive, palette.code, tint)),
        "diff-del-bg": color(blend(palette.negative, palette.code, tint)),
        "canvas-minimal": color(palette.canvasMinimal ?? palette.canvas),
      },
      tokenAliases: { accent: "brand" },
      utilityAliases: {
        card: `col ${compact ? "gap-0 p-0" : "gap-1 p-1"} rounded-lg bg-surface border-border shadow-md`,
        "focus-card": "focus:border-focus",
        field: `border border-border rounded-md bg-canvas ${pad}`,
        "field-focus": "border-focus",
        "btn-primary": `bg-brand fg-onbrand bold rounded-md ${pad}`,
        "btn-outline": `border border-border rounded-md ${pad}`,
        "btn-ghost": `rounded-md fg-muted ${pad}`,
        chip: `border border-border rounded-md bg-raised ${pad}`,
        rail: "bg-canvas border-border",
        "rail-item-selected": "bg-raised",
        kbd: "border border-border rounded-sm px-1 fg-muted",
      },
      glyphs: {},
    }),
  );
}

/** The inline presentation palette for one design theme; it agrees with the theme tokens. */
export function presentationPalette(id: DesignThemeId): PresentationPalette {
  const palette: DesignPalette = DESIGN_THEMES[id];
  return {
    canvas: color(palette.canvas),
    surface: color(palette.surface),
    raised: color(palette.hover),
    actionForeground: color(palette.mode === "dark" ? palette.canvas : palette.surface),
    indigo: color(palette.focus),
    selectionForeground: color(palette.mode === "dark" ? palette.canvas : palette.surface),
    mist: color(palette.text),
    muted: color(palette.muted),
    coral: color(palette.accent),
    border: color(palette.line),
    roleUser: color(palette.roleUser),
    canvasMinimal: color(palette.canvasMinimal ?? palette.canvas),
  };
}
