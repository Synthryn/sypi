import { contrast, ensureContrast, isHexColor, mix } from "./color.ts";
import { auditContrast, INK, layerAbove, readableTone, resolveTheme } from "./derive.ts";
import type { ThemeSpec } from "./tokens.ts";

export const TERMINAL_THEME_ID = "terminal";

/** What a terminal says about its own colours; `null` for a part it did not answer. */
export interface TerminalColors {
  readonly foreground: string | null;
  readonly background: string | null;
  /** The 16 ANSI colours. */
  readonly palette: readonly string[] | null;
}

/** The Terminal theme until the terminal answers, and wherever it cannot: the default look. */
export const TERMINAL_FALLBACK: ThemeSpec = {
  id: TERMINAL_THEME_ID,
  name: "Terminal",
  extends: "synthryn",
};

// Above AA, so a selected row's tint still fits between the text and its ground.
const INK_CONTRAST = 7;
const SUBTLE_CONTRAST = 5.5;

const ANSI = { danger: 1, success: 2, warning: 3, accent: 4, info: 6 } as const;
const ANSI_FALLBACK = {
  danger: "#f85149",
  success: "#3fb950",
  warning: "#d29922",
  accent: "#58a6ff",
  info: "#39c5cf",
} as const;

/**
 * The Terminal theme in the terminal's own colours, each moved only as far as it takes to stay
 * readable. The fallback when the background is unknown, or is a mid grey nothing reads well on.
 */
export function terminalTheme(colors: TerminalColors | null): ThemeSpec {
  const canvas = colors?.background;
  if (!isHexColor(canvas)) return TERMINAL_FALLBACK;
  const dark = contrast("#ffffff", canvas) > contrast("#000000", canvas);
  const pole = dark ? "#ffffff" : "#000000";
  const surface = layerAbove(pole, canvas);
  const raised = layerAbove(pole, surface);
  const overlay = dark ? layerAbove(pole, raised) : raised;
  const grounds = [canvas, surface, raised, overlay];
  const said = colors?.foreground;
  const ink = ensureContrast(
    isHexColor(said) ? said : INK[dark ? "dark" : "light"],
    grounds,
    INK_CONTRAST,
  );
  const hue = (role: keyof typeof ANSI): string => {
    const own = colors?.palette?.[ANSI[role]];
    return readableTone(isHexColor(own) ? own : ANSI_FALLBACK[role], grounds, surface);
  };
  const spec: ThemeSpec = {
    id: TERMINAL_THEME_ID,
    name: TERMINAL_FALLBACK.name,
    scheme: dark ? "dark" : "light",
    colors: {
      canvas,
      surface,
      raised,
      overlay,
      ink,
      subtle: ensureContrast(mix(ink, surface, 0.62), grounds, SUBTLE_CONTRAST),
      accent: hue("accent"),
      success: hue("success"),
      warning: hue("warning"),
      danger: hue("danger"),
      info: hue("info"),
    },
  };
  const readable = auditContrast(resolveTheme(spec.id, new Map([[spec.id, spec]]))).length === 0;
  return readable ? spec : TERMINAL_FALLBACK;
}
