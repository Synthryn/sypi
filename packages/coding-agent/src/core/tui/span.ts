import { visibleWidth } from "@synthryn/sypi-tui";
import type { ThemeBg, ThemeColor } from "../../modes/interactive/theme/theme.ts";

export type Foreground = (color: ThemeColor, text: string) => string;
export type Background = (color: ThemeBg, text: string) => string;

/** Structural theme contract accepted across source, package, and extension boundaries. */
export interface BoundTheme {
  readonly fg: Foreground;
  readonly bg: Background;
  readonly bold: (text: string) => string;
}

export interface SurfaceTheme extends BoundTheme {
  readonly surface?: (color: ThemeBg, text: string, width?: number) => string;
}

/** Bind theme methods before passing them into render callbacks. */
export function bindTheme(theme: BoundTheme): BoundTheme {
  return {
    fg: (color, text) => theme.fg(color, text),
    bg: (color, text) => theme.bg(color, text),
    bold: (text) => theme.bold(text),
  };
}

/** Bind the optional semantic-surface painter and degrade decorative paint safely. */
export function bindSurfacePainter(
  theme: SurfaceTheme,
  color: ThemeBg,
  width: number,
): ((line: string) => string) | undefined {
  const surface = theme.surface;
  if (surface === undefined) return undefined;
  return (line) => {
    try {
      return surface.call(theme, color, line, width);
    } catch {
      // Older structural themes can omit semantic roles; unpainted chrome remains usable.
      return line;
    }
  };
}

export type StyledText = string | StyledSpan | readonly StyledText[];

export interface StyledSpan {
  readonly foreground?: ThemeColor;
  readonly background?: ThemeBg;
  readonly content: readonly StyledText[];
}

/** Root TUI's pre-absorption span shape, accepted at the package boundary. */
export interface LegacyStyledSpan {
  readonly role?: ThemeColor;
  readonly bg?: ThemeBg;
  readonly content: readonly LegacyStyledText[];
}

export type LegacyStyledText = string | LegacyStyledSpan | readonly LegacyStyledText[];

/** Build a root-compatible foreground span during package migration. */
export function legacySpan(role: ThemeColor, ...content: LegacyStyledText[]): LegacyStyledSpan {
  return { role, content };
}

/** Build a root-compatible background span during package migration. */
export function legacyBackgroundSpan(
  bg: ThemeBg,
  ...content: LegacyStyledText[]
): LegacyStyledSpan {
  return { bg, content };
}

function isLegacyList(value: LegacyStyledText): value is readonly LegacyStyledText[] {
  return Array.isArray(value);
}

/** Translate a root span tree without repainting or flattening its nesting. */
export function adaptLegacyStyledText(text: LegacyStyledText): StyledText {
  if (typeof text === "string") return text;
  if (isLegacyList(text)) return text.map(adaptLegacyStyledText);
  return {
    ...(text.role === undefined ? {} : { foreground: text.role }),
    ...(text.bg === undefined ? {} : { background: text.bg }),
    content: text.content.map(adaptLegacyStyledText),
  };
}

export function span(foreground: ThemeColor, ...content: StyledText[]): StyledSpan {
  return { foreground, content };
}

export function backgroundSpan(background: ThemeBg, ...content: StyledText[]): StyledSpan {
  return { background, content };
}

interface PaintRun {
  readonly foreground: ThemeColor | undefined;
  readonly background: ThemeBg | undefined;
  text: string;
}

function flatten(
  node: StyledText,
  foreground: ThemeColor | undefined,
  background: ThemeBg | undefined,
  runs: PaintRun[],
): void {
  if (typeof node === "string") {
    if (node === "") return;
    const previous = runs.at(-1);
    if (
      previous !== undefined &&
      previous.foreground === foreground &&
      previous.background === background
    ) {
      previous.text += node;
      return;
    }
    runs.push({ foreground, background, text: node });
    return;
  }
  if ("content" in node) {
    const nextForeground = node.foreground ?? foreground;
    const nextBackground = node.background ?? background;
    for (const child of node.content) flatten(child, nextForeground, nextBackground, runs);
    return;
  }
  for (const child of node) flatten(child, foreground, background, runs);
}

export function renderStyledText(text: StyledText, theme: Pick<BoundTheme, "fg" | "bg">): string {
  const runs: PaintRun[] = [];
  flatten(text, undefined, undefined, runs);
  let rendered = "";
  for (const run of runs) {
    const foreground = run.foreground === undefined ? run.text : theme.fg(run.foreground, run.text);
    rendered += run.background === undefined ? foreground : theme.bg(run.background, foreground);
  }
  return rendered;
}

export function styledWidth(text: StyledText): number {
  const runs: PaintRun[] = [];
  flatten(text, undefined, undefined, runs);
  return runs.reduce((total, run) => total + visibleWidth(run.text), 0);
}

/** Render a root-compatible styled tree through the package-native span owner. */
export function renderLegacyStyledText(
  text: LegacyStyledText,
  fg: Foreground,
  bg?: Background,
): string {
  return renderStyledText(adaptLegacyStyledText(text), {
    fg,
    bg: bg ?? ((_color, content): string => content),
  });
}

/** Measure a root-compatible styled tree through the package-native span owner. */
export function legacyStyledWidth(text: LegacyStyledText): number {
  return styledWidth(adaptLegacyStyledText(text));
}
