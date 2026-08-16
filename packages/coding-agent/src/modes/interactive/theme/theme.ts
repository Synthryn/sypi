import {
  type EditorTheme,
  getCapabilities,
  type MarkdownTheme,
  type RgbColor,
  type SelectListTheme,
  type SettingsListTheme,
} from "@synthryn/sypi-tui";
import chalk from "chalk";
import type { AppearanceMode } from "../../../core/appearance.ts";
import { highlight, supportsLanguage } from "../../../utils/syntax-highlight.ts";
import { ansi256ToHex } from "./ansi-palette.ts";
import {
  darkCanvas,
  hexToRgb,
  THEME_SURFACE_ROLES,
  resolveThemeColors,
  resolveVarRefs,
  withThemeColorFallbacks,
  type ColorValue,
  type ThemeBg,
  type ThemeColor,
  type ThemeSurface,
} from "./theme-palette.ts";
import { Theme } from "./theme-model.ts";
import {
  getAvailableThemes as getAvailableThemesFromLoader,
  getAvailableThemesWithPaths as getAvailableThemesWithPathsFromLoader,
  getBuiltinThemeNames,
  getThemeByName as getThemeByNameFromLoader,
  DEFAULT_THEME,
  loadThemeFromPath,
  loadThemeJson,
  resolveThemeAppearance as resolveThemeAppearanceFromLoader,
  type TerminalTheme,
  type ThemeInfo,
} from "./theme-loading.ts";
import {
  getCurrentThemeName,
  getRegisteredThemes,
  initTheme as initThemeFromRegistry,
  onThemeChange,
  setRegisteredThemes,
  setTheme,
  setThemeInstance,
  stopThemeWatcher,
  theme,
} from "./theme-registry.ts";

export { darkCanvas, DEFAULT_THEME, THEME_SURFACE_ROLES, Theme };
export type { ColorValue, ThemeBg, ThemeColor, ThemeSurface };
export type { TerminalTheme, ThemeInfo };
export { loadThemeFromPath };
export { parseAutoThemeSetting, resolveThemeSetting, themeIdentityName } from "./theme-loading.ts";
export { onThemeChange, setRegisteredThemes, setTheme, setThemeInstance, stopThemeWatcher, theme };

export function getAvailableThemes(): string[] {
  return getAvailableThemesFromLoader(getRegisteredThemes());
}

export function getAvailableThemesWithPaths(): ThemeInfo[] {
  return getAvailableThemesWithPathsFromLoader(getRegisteredThemes());
}

export function getThemeByName(name: string): Theme | undefined {
  return getThemeByNameFromLoader(name, getRegisteredThemes());
}

export function resolveThemeAppearance(
  identity: string,
  appearance: AppearanceMode,
  terminalTheme: TerminalTheme,
  availableThemes: readonly string[] = getAvailableThemes(),
): string | undefined {
  return resolveThemeAppearanceFromLoader(identity, appearance, terminalTheme, availableThemes);
}

export function initTheme(themeName?: string, enableWatcher: boolean = false): void {
  initThemeFromRegistry(themeName ?? getDefaultTheme(), enableWatcher);
}

/** Applied terminal theme policy; raw terminal appearance stays diagnostic-only. */
export type AppliedTerminalTheme = "dark";

export interface TerminalThemeDetection {
  /** Applied theme policy. Terminal appearance hints never select a light theme. */
  theme: AppliedTerminalTheme;
  /** Raw terminal hint retained for diagnostics and compatibility only. */
  detectedFamily: TerminalTheme;
  source: "terminal background" | "COLORFGBG" | "fallback";
  detail: string;
  confidence: "high" | "low";
}

export interface TerminalThemeDetectionOptions {
  env?: NodeJS.ProcessEnv | undefined;
}

export interface TerminalBackgroundThemeDetector {
  queryTerminalBackgroundColor({ timeoutMs }: { timeoutMs: number }): Promise<RgbColor | undefined>;
}

export interface TerminalAutoThemeDetector extends TerminalBackgroundThemeDetector {
  queryTerminalColorScheme?({
    timeoutMs,
  }: {
    timeoutMs: number;
  }): Promise<TerminalTheme | undefined>;
}

export interface TerminalBackgroundThemeDetectionOptions extends TerminalThemeDetectionOptions {
  ui: TerminalBackgroundThemeDetector;
  timeoutMs: number;
}

export interface TerminalAutoThemeDetectionOptions extends TerminalThemeDetectionOptions {
  ui: TerminalAutoThemeDetector;
  timeoutMs: number;
}

function getColorFgBgBackgroundIndex(colorfgbg: string): number | undefined {
  const parts = colorfgbg.split(";");
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part === undefined) continue;
    const bg = parseInt(part.trim(), 10);
    if (Number.isInteger(bg) && bg >= 0 && bg <= 255) {
      return bg;
    }
  }
  return undefined;
}

function linearChannel(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function getRgbColorLuminance({ r, g, b }: RgbColor): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function getRawThemeForRgbColor(rgb: RgbColor): TerminalTheme {
  return getRgbColorLuminance(rgb) >= 0.5 ? "light" : "dark";
}

/** Legacy RGB diagnostic; the applied result is intentionally always dark. */
export function getThemeForRgbColor(_rgb: RgbColor): AppliedTerminalTheme {
  return "dark";
}

export function detectTerminalBackgroundFromEnv(
  options: TerminalThemeDetectionOptions = {},
): TerminalThemeDetection {
  const env = options.env ?? process.env;
  const colorfgbg = env["COLORFGBG"] || "";
  const bg = getColorFgBgBackgroundIndex(colorfgbg);
  if (bg !== undefined) {
    const detectedFamily = getRawThemeForRgbColor(hexToRgb(ansi256ToHex(bg)));
    return {
      theme: "dark",
      detectedFamily,
      source: "COLORFGBG",
      detail: `background color index ${bg}`,
      confidence: "high",
    };
  }

  return {
    theme: "dark",
    detectedFamily: "dark",
    source: "fallback",
    detail: "no terminal background hint found",
    confidence: "low",
  };
}

export async function detectTerminalBackgroundTheme({
  ui,
  timeoutMs,
  env,
}: TerminalBackgroundThemeDetectionOptions): Promise<TerminalThemeDetection> {
  try {
    const rgb = await ui.queryTerminalBackgroundColor({ timeoutMs });
    if (rgb) {
      return {
        theme: getThemeForRgbColor(rgb),
        detectedFamily: getRawThemeForRgbColor(rgb),
        source: "terminal background",
        detail: `OSC 11 background rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`,
        confidence: "high",
      };
    }
  } catch {
    // Fall back to environment-based detection when the terminal query fails.
  }

  return detectTerminalBackgroundFromEnv({ env });
}

export async function detectTerminalThemeForAuto({
  ui,
  timeoutMs,
  env,
}: TerminalAutoThemeDetectionOptions): Promise<AppliedTerminalTheme> {
  try {
    const colorScheme = await ui.queryTerminalColorScheme?.({ timeoutMs });
    if (colorScheme) return "dark";
  } catch {
    // Fall back to OSC 11 / COLORFGBG detection when color-scheme DSR is unsupported.
  }
  return (await detectTerminalBackgroundTheme({ ui, timeoutMs, env })).theme;
}

export function selectBuiltinTheme(
  env: NodeJS.ProcessEnv,
  trueColor: boolean,
  available: readonly string[] = getBuiltinThemeNames(),
): string {
  const name = trueColor
    ? DEFAULT_THEME
    : (env["TERM"] ?? "").includes("256color")
      ? `${DEFAULT_THEME}-256`
      : `${DEFAULT_THEME}-16`;
  return available.includes(name) ? name : DEFAULT_THEME;
}

export function getDefaultTheme(): string {
  return selectBuiltinTheme(process.env, getCapabilities().trueColor);
}

export function getResolvedThemeColors(themeName?: string): Record<string, string> {
  const name = themeName ?? getCurrentThemeName() ?? getDefaultTheme();
  const themeJson = loadThemeJson(name, getRegisteredThemes());
  const resolved = resolveThemeColors(withThemeColorFallbacks(themeJson.colors), themeJson.vars);

  // Default text color for empty values (terminal uses default fg color)
  const defaultText = "#e5e5e7";

  const cssColors: Record<string, string> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (typeof value === "number") {
      cssColors[key] = ansi256ToHex(value);
    } else if (value === "") {
      // Empty means default terminal color - use sensible fallback for HTML
      cssColors[key] = defaultText;
    } else {
      cssColors[key] = value;
    }
  }
  return cssColors;
}

/**
 * Check if a theme is a "light" theme (for CSS that needs light/dark variants).
 * Reads the theme's declared `canvas` polarity rather than its name — most
 * light themes are not literally named "light" (sypi-ripple-light, etc).
 */
export function isLightTheme(_themeName?: string): boolean {
  return false;
}

/**
 * Get explicit export colors from theme JSON, if specified.
 * Returns undefined for each color that isn't explicitly set.
 */
export function getThemeExportColors(themeName?: string): {
  pageBg?: string | undefined;
  cardBg?: string | undefined;
  infoBg?: string | undefined;
} {
  const name = themeName ?? getCurrentThemeName() ?? getDefaultTheme();
  try {
    const themeJson = loadThemeJson(name, getRegisteredThemes());
    const exportSection = themeJson.export;
    if (!exportSection) return {};

    const vars = themeJson.vars ?? {};
    const resolve = (value: ColorValue | undefined): string | undefined => {
      if (value === undefined) return undefined;
      const resolved = resolveVarRefs(value, vars);
      if (typeof resolved === "number") return ansi256ToHex(resolved);
      if (resolved === "") return undefined;
      return resolved;
    };

    return {
      pageBg: resolve(exportSection.pageBg),
      cardBg: resolve(exportSection.cardBg),
      infoBg: resolve(exportSection.infoBg),
    };
  } catch {
    return {};
  }
}

type CliHighlightTheme = Record<string, (s: string) => string>;

let cachedHighlightThemeFor: Theme | undefined;
let cachedCliHighlightTheme: CliHighlightTheme | undefined;

function buildCliHighlightTheme(t: Theme): CliHighlightTheme {
  return {
    keyword: (s: string) => t.fg("syntaxKeyword", s),
    built_in: (s: string) => t.fg("syntaxType", s),
    literal: (s: string) => t.fg("syntaxNumber", s),
    number: (s: string) => t.fg("syntaxNumber", s),
    regexp: (s: string) => t.fg("syntaxString", s),
    string: (s: string) => t.fg("syntaxString", s),
    comment: (s: string) => t.fg("syntaxComment", s),
    doctag: (s: string) => t.fg("syntaxComment", s),
    meta: (s: string) => t.fg("muted", s),
    function: (s: string) => t.fg("syntaxFunction", s),
    title: (s: string) => t.fg("syntaxFunction", s),
    class: (s: string) => t.fg("syntaxType", s),
    type: (s: string) => t.fg("syntaxType", s),
    tag: (s: string) => t.fg("syntaxPunctuation", s),
    name: (s: string) => t.fg("syntaxKeyword", s),
    attr: (s: string) => t.fg("syntaxVariable", s),
    variable: (s: string) => t.fg("syntaxVariable", s),
    params: (s: string) => t.fg("syntaxVariable", s),
    operator: (s: string) => t.fg("syntaxOperator", s),
    punctuation: (s: string) => t.fg("syntaxPunctuation", s),
    emphasis: (s: string) => t.italic(s),
    strong: (s: string) => t.bold(s),
    link: (s: string) => t.underline(s),
    addition: (s: string) => t.fg("toolDiffAdded", s),
    deletion: (s: string) => t.fg("toolDiffRemoved", s),
  };
}

function getCliHighlightTheme(t: Theme): CliHighlightTheme {
  if (cachedHighlightThemeFor !== t || !cachedCliHighlightTheme) {
    cachedHighlightThemeFor = t;
    cachedCliHighlightTheme = buildCliHighlightTheme(t);
  }
  return cachedCliHighlightTheme;
}

/**
 * Highlight code with syntax coloring based on file extension or language.
 * Returns array of highlighted lines.
 */
export function highlightCode(code: string, lang?: string): string[] {
  // Validate language before highlighting to avoid stderr spam from cli-highlight
  const validLang = lang && supportsLanguage(lang) ? lang : undefined;
  // Skip highlighting when no valid language is specified. cli-highlight's
  // auto-detection is unreliable and can misidentify prose as AppleScript,
  // LiveCodeServer, etc., coloring random English words as keywords.
  if (!validLang) {
    return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
  }
  const opts = {
    language: validLang,
    ignoreIllegals: true,
    theme: getCliHighlightTheme(theme),
  };
  try {
    return highlight(code, opts).split("\n");
  } catch {
    return code.split("\n").map((line) => theme.fg("mdCodeBlock", line));
  }
}

/**
 * Get language identifier from file path extension.
 */
export function getLanguageFromPath(filePath: string): string | undefined {
  const ext = filePath.split(".").pop()?.toLowerCase();
  if (!ext) return undefined;

  const extToLang: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    rb: "ruby",
    rs: "rust",
    go: "go",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    c: "c",
    h: "c",
    cpp: "cpp",
    cc: "cpp",
    cxx: "cpp",
    hpp: "cpp",
    cs: "csharp",
    php: "php",
    sh: "bash",
    bash: "bash",
    zsh: "bash",
    fish: "fish",
    ps1: "powershell",
    sql: "sql",
    html: "html",
    htm: "html",
    css: "css",
    scss: "scss",
    sass: "sass",
    less: "less",
    json: "json",
    yaml: "yaml",
    yml: "yaml",
    toml: "toml",
    xml: "xml",
    md: "markdown",
    markdown: "markdown",
    dockerfile: "dockerfile",
    makefile: "makefile",
    cmake: "cmake",
    lua: "lua",
    perl: "perl",
    r: "r",
    scala: "scala",
    clj: "clojure",
    ex: "elixir",
    exs: "elixir",
    erl: "erlang",
    hs: "haskell",
    ml: "ocaml",
    vim: "vim",
    graphql: "graphql",
    proto: "protobuf",
    tf: "hcl",
    hcl: "hcl",
  };

  return extToLang[ext];
}

export function getMarkdownTheme(): MarkdownTheme {
  return {
    heading: (text: string) => theme.fg("mdHeading", text),
    link: (text: string) => theme.fg("mdLink", text),
    linkUrl: (text: string) => theme.fg("mdLinkUrl", text),
    code: (text: string) => theme.fg("mdCode", text),
    codeBlock: (text: string) => theme.fg("mdCodeBlock", text),
    codeBlockBorder: (text: string) => theme.fg("mdCodeBlockBorder", text),
    quote: (text: string) => theme.fg("mdQuote", text),
    quoteBorder: (text: string) => theme.fg("mdQuoteBorder", text),
    hr: (text: string) => theme.fg("mdHr", text),
    listBullet: (text: string) => theme.fg("mdListBullet", text),
    bold: (text: string) => theme.bold(text),
    italic: (text: string) => theme.italic(text),
    underline: (text: string) => theme.underline(text),
    strikethrough: (text: string) => chalk.strikethrough(text),
    highlightCode,
  };
}

export function getSelectListTheme(): SelectListTheme {
  return {
    selectedPrefix: (text: string) => theme.fg("accent", text),
    selectedText: (text: string) => theme.fg("accent", text),
    description: (text: string) => theme.fg("muted", text),
    scrollInfo: (text: string) => theme.fg("muted", text),
    noMatch: (text: string) => theme.fg("muted", text),
  };
}

export function getEditorTheme(): EditorTheme {
  return {
    borderColor: (text: string) => theme.fg("borderMuted", text),
    selectList: getSelectListTheme(),
    composer: {
      frame: (text: string) => theme.fg("borderAccent", text),
      label: (text: string) => theme.fg("accent", text),
      hint: (text: string) => theme.fg("muted", text),
    },
  };
}

export function getSettingsListTheme(): SettingsListTheme {
  return {
    label: (text: string, selected: boolean) =>
      selected ? theme.bold(theme.fg("accent", text)) : text,
    value: (text: string, selected: boolean) =>
      selected ? theme.bold(theme.fg("accent", text)) : theme.fg("muted", text),
    description: (text: string) => theme.fg("dim", text),
    cursor: theme.bold(theme.fg("accent", "→ ")),
    hint: (text: string) => theme.fg("dim", text),
    group: (text: string) => theme.bold(theme.fg("borderAccent", text)),
  };
}
