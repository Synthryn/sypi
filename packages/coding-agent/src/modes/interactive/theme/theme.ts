import * as fs from "node:fs";
import * as path from "node:path";
import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import {
  type EditorTheme,
  getCapabilities,
  type MarkdownTheme,
  type RgbColor,
  type SelectListTheme,
  type SettingsListTheme,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import chalk from "chalk";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import { getCustomThemesDir, getThemesDir } from "../../../config.ts";
import type { AppearanceMode } from "../../../core/appearance.ts";
import type { SourceInfo } from "../../../core/source-info.ts";
import { closeWatcher, watchWithErrorHandler } from "../../../utils/fs-watch.ts";
import { highlight, supportsLanguage } from "../../../utils/syntax-highlight.ts";

// ============================================================================
// Types & Schema
// ============================================================================

const ColorValueSchema = Type.Union([
  Type.String(), // hex "#ff0000", var ref "primary", or empty ""
  Type.Integer({ minimum: 0, maximum: 255 }), // 256-color index
]);

type ColorValue = Static<typeof ColorValueSchema>;
const ThemeCanvasSchema = Type.Union([Type.Literal("dark"), Type.Literal("light")]);

/** Application chrome stays stable while identities vary foreground and border cues. */
export const darkCanvas = "#17151d";
/** Application chrome stays stable while identities vary foreground and border cues. */
export const lightCanvas = "#f8f7fb";

const ThemeJsonSchema = Type.Object(
  {
    $schema: Type.Optional(Type.String()),
    name: Type.String({ minLength: 1, pattern: "^[^/]+$" }),
    canvas: ThemeCanvasSchema,
    vars: Type.Optional(Type.Record(Type.String(), ColorValueSchema)),
    colors: Type.Object(
      {
        // Core UI (10 colors)
        accent: ColorValueSchema,
        border: ColorValueSchema,
        borderAccent: ColorValueSchema,
        borderMuted: ColorValueSchema,
        success: ColorValueSchema,
        error: ColorValueSchema,
        warning: ColorValueSchema,
        muted: ColorValueSchema,
        dim: ColorValueSchema,
        text: ColorValueSchema,
        thinkingText: ColorValueSchema,
        // Backgrounds & Content Text (11 colors)
        selectedBg: ColorValueSchema,
        userMessageBg: ColorValueSchema,
        userMessageText: ColorValueSchema,
        customMessageBg: ColorValueSchema,
        customMessageText: ColorValueSchema,
        customMessageLabel: ColorValueSchema,
        toolPendingBg: ColorValueSchema,
        toolSuccessBg: ColorValueSchema,
        toolErrorBg: ColorValueSchema,
        toolTitle: ColorValueSchema,
        toolOutput: ColorValueSchema,
        // Markdown (10 colors)
        mdHeading: ColorValueSchema,
        mdLink: ColorValueSchema,
        mdLinkUrl: ColorValueSchema,
        mdCode: ColorValueSchema,
        mdCodeBlock: ColorValueSchema,
        mdCodeBlockBorder: ColorValueSchema,
        mdQuote: ColorValueSchema,
        mdQuoteBorder: ColorValueSchema,
        mdHr: ColorValueSchema,
        mdListBullet: ColorValueSchema,
        // Tool Diffs (3 colors)
        toolDiffAdded: ColorValueSchema,
        toolDiffRemoved: ColorValueSchema,
        toolDiffContext: ColorValueSchema,
        // Syntax Highlighting (9 colors)
        syntaxComment: ColorValueSchema,
        syntaxKeyword: ColorValueSchema,
        syntaxFunction: ColorValueSchema,
        syntaxVariable: ColorValueSchema,
        syntaxString: ColorValueSchema,
        syntaxNumber: ColorValueSchema,
        syntaxType: ColorValueSchema,
        syntaxOperator: ColorValueSchema,
        syntaxPunctuation: ColorValueSchema,
        // Thinking Level Borders (6 colors)
        thinkingOff: ColorValueSchema,
        thinkingMinimal: ColorValueSchema,
        thinkingLow: ColorValueSchema,
        thinkingMedium: ColorValueSchema,
        thinkingHigh: ColorValueSchema,
        thinkingXhigh: ColorValueSchema,
        thinkingMax: Type.Optional(ColorValueSchema),
        // Bash Mode (1 color)
        bashMode: ColorValueSchema,
      },
      { additionalProperties: false },
    ),
    export: Type.Optional(
      Type.Object(
        {
          pageBg: Type.Optional(ColorValueSchema),
          cardBg: Type.Optional(ColorValueSchema),
          infoBg: Type.Optional(ColorValueSchema),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

type ThemeJson = Static<typeof ThemeJsonSchema>;

const validateThemeJson = Compile(ThemeJsonSchema);

export type ThemeColor =
  | "accent"
  | "border"
  | "borderAccent"
  | "borderMuted"
  | "success"
  | "error"
  | "warning"
  | "muted"
  | "dim"
  | "text"
  | "thinkingText"
  | "userMessageText"
  | "customMessageText"
  | "customMessageLabel"
  | "toolTitle"
  | "toolOutput"
  | "mdHeading"
  | "mdLink"
  | "mdLinkUrl"
  | "mdCode"
  | "mdCodeBlock"
  | "mdCodeBlockBorder"
  | "mdQuote"
  | "mdQuoteBorder"
  | "mdHr"
  | "mdListBullet"
  | "toolDiffAdded"
  | "toolDiffRemoved"
  | "toolDiffContext"
  | "syntaxComment"
  | "syntaxKeyword"
  | "syntaxFunction"
  | "syntaxVariable"
  | "syntaxString"
  | "syntaxNumber"
  | "syntaxType"
  | "syntaxOperator"
  | "syntaxPunctuation"
  | "thinkingOff"
  | "thinkingMinimal"
  | "thinkingLow"
  | "thinkingMedium"
  | "thinkingHigh"
  | "thinkingXhigh"
  | "thinkingMax"
  | "bashMode";

export type ThemeBg =
  | "canvasBg"
  | "transcriptBg"
  | "panelBg"
  | "composerBg"
  | "footerBg"
  | "inputBg"
  | "cardBg"
  | "selectedBg"
  | "userMessageBg"
  | "customMessageBg"
  | "toolPendingBg"
  | "toolSuccessBg"
  | "toolErrorBg";

/** Every terminal surface has one semantic owner; components never invent a background. */
export const THEME_SURFACE_ROLES = {
  canvas: "canvasBg",
  transcript: "transcriptBg",
  panel: "panelBg",
  modal: "cardBg",
  composer: "composerBg",
  input: "inputBg",
  footer: "footerBg",
  card: "cardBg",
  userMessage: "userMessageBg",
  customMessage: "customMessageBg",
  toolPending: "toolPendingBg",
  toolSuccess: "toolSuccessBg",
  toolError: "toolErrorBg",
  selection: "selectedBg",
} as const satisfies Readonly<Record<string, ThemeBg>>;

export type ThemeSurface = keyof typeof THEME_SURFACE_ROLES;

type ColorMode = "truecolor" | "256color" | "16color" | "none";
const DEFAULT_THEME = "synthryn";

// ============================================================================
// Color Utilities
// ============================================================================

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace("#", "");
  if (cleaned.length !== 6) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  const r = parseInt(cleaned.substring(0, 2), 16);
  const g = parseInt(cleaned.substring(2, 4), 16);
  const b = parseInt(cleaned.substring(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return { r, g, b };
}

// The 6x6x6 color cube channel values (indices 0-5)
const CUBE_VALUES = [0, 95, 135, 175, 215, 255];

// Grayscale ramp values (indices 232-255, 24 grays from 8 to 238)
const GRAY_VALUES = Array.from({ length: 24 }, (_, i) => 8 + i * 10);

const ANSI_16_RGB = [
  { r: 0, g: 0, b: 0 },
  { r: 128, g: 0, b: 0 },
  { r: 0, g: 128, b: 0 },
  { r: 128, g: 128, b: 0 },
  { r: 0, g: 0, b: 128 },
  { r: 128, g: 0, b: 128 },
  { r: 0, g: 128, b: 128 },
  { r: 192, g: 192, b: 192 },
  { r: 128, g: 128, b: 128 },
  { r: 255, g: 0, b: 0 },
  { r: 0, g: 255, b: 0 },
  { r: 255, g: 255, b: 0 },
  { r: 0, g: 0, b: 255 },
  { r: 255, g: 0, b: 255 },
  { r: 0, g: 255, b: 255 },
  { r: 255, g: 255, b: 255 },
] as const;

function colorRampValue(ramp: readonly number[], index: number): number {
  const value = ramp[index];
  if (value === undefined) throw new Error(`Invalid theme color ramp index: ${index}`);
  return value;
}

function findClosestCubeIndex(value: number): number {
  let minDist = Infinity;
  let minIdx = 0;
  for (let i = 0; i < CUBE_VALUES.length; i++) {
    const dist = Math.abs(value - colorRampValue(CUBE_VALUES, i));
    if (dist < minDist) {
      minDist = dist;
      minIdx = i;
    }
  }
  return minIdx;
}

function findClosestGrayIndex(gray: number): number {
  let minDist = Infinity;
  let minIdx = 0;
  for (let i = 0; i < GRAY_VALUES.length; i++) {
    const dist = Math.abs(gray - colorRampValue(GRAY_VALUES, i));
    if (dist < minDist) {
      minDist = dist;
      minIdx = i;
    }
  }
  return minIdx;
}

function colorDistance(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  // Weighted Euclidean distance (human eye is more sensitive to green)
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
}

function rgbTo256(r: number, g: number, b: number): number {
  // Find closest color in the 6x6x6 cube
  const rIdx = findClosestCubeIndex(r);
  const gIdx = findClosestCubeIndex(g);
  const bIdx = findClosestCubeIndex(b);
  const cubeR = colorRampValue(CUBE_VALUES, rIdx);
  const cubeG = colorRampValue(CUBE_VALUES, gIdx);
  const cubeB = colorRampValue(CUBE_VALUES, bIdx);
  const cubeIndex = 16 + 36 * rIdx + 6 * gIdx + bIdx;
  const cubeDist = colorDistance(r, g, b, cubeR, cubeG, cubeB);

  // Find closest grayscale
  const gray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  const grayIdx = findClosestGrayIndex(gray);
  const grayValue = colorRampValue(GRAY_VALUES, grayIdx);
  const grayIndex = 232 + grayIdx;
  const grayDist = colorDistance(r, g, b, grayValue, grayValue, grayValue);

  // Check if color has noticeable saturation (hue matters)
  // If max-min spread is significant, prefer cube to preserve tint
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const spread = maxC - minC;

  // Only consider grayscale if color is nearly neutral (spread < 10)
  // AND grayscale is actually closer
  if (spread < 10 && grayDist < cubeDist) {
    return grayIndex;
  }

  return cubeIndex;
}

function rgbTo16(r: number, g: number, b: number): number {
  let nearest = 0;
  let distance = Infinity;
  for (let index = 0; index < ANSI_16_RGB.length; index += 1) {
    const candidate = ANSI_16_RGB[index];
    if (candidate === undefined) continue;
    const next = colorDistance(r, g, b, candidate.r, candidate.g, candidate.b);
    if (next < distance) {
      nearest = index;
      distance = next;
    }
  }
  return nearest;
}

function hexTo256(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return rgbTo256(r, g, b);
}

function ansi16Index(color: number): number {
  if (color < 0 || color > 255) throw new Error(`ANSI color value out of range: ${color}`);
  if (color < 16) return color;
  const { r, g, b } = hexToRgb(ansi256ToHex(color));
  return rgbTo16(r, g, b);
}

function fgAnsi(color: string | number, mode: ColorMode): string {
  if (mode === "none") return "";
  if (color === "") return "\x1b[39m";
  if (mode === "16color" && typeof color === "number") {
    const index = ansi16Index(color);
    return `\x1b[${index < 8 ? 30 + index : 90 + index - 8}m`;
  }
  if (typeof color === "number") return `\x1b[38;5;${color}m`;
  if (color.startsWith("#")) {
    if (mode === "truecolor") {
      const { r, g, b } = hexToRgb(color);
      return `\x1b[38;2;${r};${g};${b}m`;
    }
    const { r, g, b } = hexToRgb(color);
    const index = mode === "16color" ? rgbTo16(r, g, b) : hexTo256(color);
    return mode === "16color"
      ? `\x1b[${index < 8 ? 30 + index : 90 + index - 8}m`
      : `\x1b[38;5;${index}m`;
  }
  throw new Error(`Invalid color value: ${color}`);
}

function bgAnsi(color: string | number, mode: ColorMode): string {
  if (mode === "none") return "";
  if (color === "") return "\x1b[49m";
  if (mode === "16color" && typeof color === "number") {
    const index = ansi16Index(color);
    return `\x1b[${index < 8 ? 40 + index : 100 + index - 8}m`;
  }
  if (typeof color === "number") return `\x1b[48;5;${color}m`;
  if (color.startsWith("#")) {
    if (mode === "truecolor") {
      const { r, g, b } = hexToRgb(color);
      return `\x1b[48;2;${r};${g};${b}m`;
    }
    const { r, g, b } = hexToRgb(color);
    const index = mode === "16color" ? rgbTo16(r, g, b) : hexTo256(color);
    return mode === "16color"
      ? `\x1b[${index < 8 ? 40 + index : 100 + index - 8}m`
      : `\x1b[48;5;${index}m`;
  }
  throw new Error(`Invalid color value: ${color}`);
}

function resolveVarRefs(
  value: ColorValue,
  vars: Record<string, ColorValue>,
  visited = new Set<string>(),
): string | number {
  if (typeof value === "number" || value === "" || value.startsWith("#")) {
    return value;
  }
  if (visited.has(value)) {
    throw new Error(`Circular variable reference detected: ${value}`);
  }
  const referencedValue = vars[value];
  if (referencedValue === undefined) {
    throw new Error(`Variable reference not found: ${value}`);
  }
  visited.add(value);
  return resolveVarRefs(referencedValue, vars, visited);
}

function resolveThemeColors<T extends Record<string, ColorValue>>(
  colors: T,
  vars: Record<string, ColorValue> = {},
): Record<keyof T, string | number> {
  const resolved: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(colors)) {
    resolved[key] = resolveVarRefs(value, vars);
  }
  return resolved as Record<keyof T, string | number>;
}

function withThemeColorFallbacks(
  colors: ThemeJson["colors"],
): ThemeJson["colors"] & { thinkingMax: ColorValue } {
  return { ...colors, thinkingMax: colors.thinkingMax ?? colors.thinkingXhigh };
}

// ============================================================================
// Theme Class
// ============================================================================

export class Theme {
  readonly name: string | undefined;
  readonly sourcePath: string | undefined;
  sourceInfo: SourceInfo | undefined;
  private fgColors: Map<ThemeColor, string>;
  private bgColors: Map<ThemeBg, string>;
  private mode: ColorMode;

  constructor(
    fgColors: Record<ThemeColor, string | number>,
    bgColors: Record<ThemeBg, string | number>,
    mode: ColorMode,
    options: {
      name?: string | undefined;
      sourcePath?: string | undefined;
      sourceInfo?: SourceInfo | undefined;
    } = {},
  ) {
    this.name = options.name;
    this.sourcePath = options.sourcePath;
    this.sourceInfo = options.sourceInfo;
    this.mode = mode;
    this.fgColors = new Map();
    const colors = { ...fgColors, thinkingMax: fgColors.thinkingMax ?? fgColors.thinkingXhigh };
    for (const [key, value] of Object.entries(colors) as [ThemeColor, string | number][]) {
      this.fgColors.set(key, fgAnsi(value, mode));
    }
    this.bgColors = new Map();
    for (const [key, value] of Object.entries(bgColors) as [ThemeBg, string | number][]) {
      this.bgColors.set(key, bgAnsi(value, mode));
    }
  }

  fg(color: ThemeColor, text: string): string {
    const ansi = this.fgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme color: ${color}`);
    if (ansi === "") return text;
    return `${ansi}${text}\x1b[39m`; // Reset only foreground color
  }

  bg(color: ThemeBg, text: string): string {
    const ansi = this.bgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme background color: ${color}`);
    if (ansi === "") return text;
    return `${ansi}${text}\x1b[49m`; // Reset only background color
  }

  /** Paint a complete semantic surface, preserving its background across nested ANSI resets. */
  surface(color: ThemeBg, text: string, width?: number): string {
    const ansi = this.bgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme background color: ${color}`);
    const clipped = width === undefined ? text : truncateToWidth(text, Math.max(1, width), "");
    const body =
      width === undefined
        ? clipped
        : clipped + " ".repeat(Math.max(0, Math.max(1, width) - visibleWidth(clipped)));
    if (ansi === "") return body;
    const rearmed =
      clipped === "" && body === ""
        ? body
        : body.replaceAll("\x1b[0m", `\x1b[0m${ansi}`).replaceAll("\x1b[49m", `\x1b[49m${ansi}`);
    return `${ansi}${rearmed}\x1b[49m`;
  }

  /** Paint by semantic surface name so generic chrome cannot borrow message backgrounds. */
  surfaceFor(surface: ThemeSurface, text: string, width?: number): string {
    return this.surface(THEME_SURFACE_ROLES[surface], text, width);
  }

  bold(text: string): string {
    return chalk.bold(text);
  }

  italic(text: string): string {
    return chalk.italic(text);
  }

  underline(text: string): string {
    return chalk.underline(text);
  }

  inverse(text: string): string {
    return chalk.inverse(text);
  }

  strikethrough(text: string): string {
    return chalk.strikethrough(text);
  }

  getFgAnsi(color: ThemeColor): string {
    const ansi = this.fgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme color: ${color}`);
    return ansi;
  }

  getBgAnsi(color: ThemeBg): string {
    const ansi = this.bgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme background color: ${color}`);
    return ansi;
  }

  getColorMode(): ColorMode {
    return this.mode;
  }

  getThinkingBorderColor(level: ThinkingLevel): (str: string) => string {
    // Map thinking levels to dedicated theme colors
    switch (level) {
      case "off":
        return (str: string) => this.fg("thinkingOff", str);
      case "minimal":
        return (str: string) => this.fg("thinkingMinimal", str);
      case "low":
        return (str: string) => this.fg("thinkingLow", str);
      case "medium":
        return (str: string) => this.fg("thinkingMedium", str);
      case "high":
        return (str: string) => this.fg("thinkingHigh", str);
      case "xhigh":
        return (str: string) => this.fg("thinkingXhigh", str);
      case "max":
        return (str: string) => this.fg("thinkingMax", str);
      default:
        return (str: string) => this.fg("thinkingOff", str);
    }
  }

  getBashModeBorderColor(): (str: string) => string {
    return (str: string) => this.fg("bashMode", str);
  }
}

// ============================================================================
// Theme Loading
// ============================================================================

let BUILTIN_THEMES: Record<string, ThemeJson> | undefined;
let BUILTIN_THEMES_ARE_EMBEDDED = false;

function getBuiltinThemes(): Record<string, ThemeJson> {
  if (!BUILTIN_THEMES) {
    // Direct process.env dot-notation reads are load-bearing: Bun --compile
    // bakes env values only for direct reads, so the compiled binary carries
    // the themes without sibling files. Each read casts inline - a local
    // alias would hide the access from the bundler.
    const embeddedThemes = getEmbeddedBuiltinThemes(
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_THEMES?: string }).SYPI_BUILD_THEMES,
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_DARK_THEME?: string }).SYPI_BUILD_DARK_THEME,
      (process.env as NodeJS.ProcessEnv & { SYPI_BUILD_LIGHT_THEME?: string })
        .SYPI_BUILD_LIGHT_THEME,
    );
    if (embeddedThemes) {
      BUILTIN_THEMES = embeddedThemes;
      BUILTIN_THEMES_ARE_EMBEDDED = true;
    } else {
      const themesDir = getThemesDir();
      BUILTIN_THEMES = Object.fromEntries(
        fs
          .readdirSync(themesDir)
          .filter((file) => file.endsWith(".json") && file !== "theme-schema.json")
          .toSorted()
          .map((file: string) => {
            const themePath = path.join(themesDir, file);
            const themeJson = parseThemeJsonContent(themePath, fs.readFileSync(themePath, "utf-8"));
            return [themeJson.name, themeJson];
          }),
      );
    }
  }
  return BUILTIN_THEMES;
}

function getEmbeddedBuiltinThemes(
  embeddedThemes: string | undefined,
  embeddedDark: string | undefined,
  embeddedLight: string | undefined,
): Record<string, ThemeJson> | undefined {
  if (embeddedThemes !== undefined) {
    try {
      const parsed: unknown = JSON.parse(embeddedThemes);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return undefined;
      }
      const themes = Object.entries(parsed).map(([name, value]) => {
        const themeJson = parseThemeJson(`embedded theme ${name}`, value);
        if (themeJson.name !== name) {
          throw new Error(
            `Embedded theme key "${name}" does not match its name "${themeJson.name}"`,
          );
        }
        return [name, themeJson] as const;
      });
      return themes.length === 0 ? undefined : Object.fromEntries(themes);
    } catch {
      return undefined;
    }
  }
  if (embeddedDark === undefined || embeddedLight === undefined) {
    return undefined;
  }

  try {
    return {
      dark: parseThemeJsonContent("embedded dark theme", embeddedDark),
      light: parseThemeJsonContent("embedded light theme", embeddedLight),
    };
  } catch {
    return undefined;
  }
}

export function getAvailableThemes(): string[] {
  return getAvailableThemesWithPaths().map(({ name }) => name);
}

export interface ThemeInfo {
  name: string;
  path: string | undefined;
}

export function getAvailableThemesWithPaths(): ThemeInfo[] {
  const themesDir = getThemesDir();
  const result: ThemeInfo[] = [];
  const seen = new Set<string>();
  const addTheme = (themeInfo: ThemeInfo) => {
    if (seen.has(themeInfo.name)) {
      return;
    }
    seen.add(themeInfo.name);
    result.push(themeInfo);
  };

  // Built-in themes
  const builtinThemes = getBuiltinThemes();
  for (const name of Object.keys(builtinThemes)) {
    addTheme({
      name,
      path: BUILTIN_THEMES_ARE_EMBEDDED ? undefined : path.join(themesDir, `${name}.json`),
    });
  }

  // Custom themes
  for (const themeInfo of getCustomThemeInfos()) {
    addTheme(themeInfo);
  }

  for (const [name, theme] of registeredThemes.entries()) {
    addTheme({ name, path: theme.sourcePath });
  }

  return result.toSorted((a, b) => a.name.localeCompare(b.name));
}

function getCustomThemeInfos(): ThemeInfo[] {
  const customThemesDir = getCustomThemesDir();
  const result: ThemeInfo[] = [];
  if (!fs.existsSync(customThemesDir)) {
    return result;
  }

  for (const file of fs.readdirSync(customThemesDir)) {
    if (!file.endsWith(".json")) {
      continue;
    }
    const themePath = path.join(customThemesDir, file);
    try {
      const customTheme = loadThemeFromPath(themePath);
      if (customTheme.name) {
        result.push({ name: customTheme.name, path: themePath });
      }
    } catch {
      // Invalid themes are ignored here; the resource loader reports them
      // during normal startup/reload.
    }
  }
  return result;
}

/**
 * The custom theme file backing `name`, refused when the name does not stay a
 * direct child of the themes directory. Theme names arrive from settings,
 * profiles and CLI arguments, so joining one in unchecked (`../../id_rsa` and
 * friends) turns a theme lookup into an arbitrary .json read.
 */
function resolveCustomThemePath(name: string): string {
  const customThemesDir = path.resolve(getCustomThemesDir());
  const themePath = path.resolve(customThemesDir, `${name}.json`);
  if (path.dirname(themePath) !== customThemesDir) {
    throw new Error(`Invalid theme name "${name}": theme names cannot address a path`);
  }
  return themePath;
}

function assertThemeNameIsValid(name: string): void {
  if (name.includes("/")) {
    throw new Error(
      `Invalid theme name "${name}": theme names cannot contain "/" because it is reserved for automatic light/dark theme settings.`,
    );
  }
}

function parseThemeJson(label: string, json: unknown): ThemeJson {
  if (typeof json === "object" && json !== null && !Array.isArray(json) && !("canvas" in json)) {
    throw new Error(
      `Invalid theme "${label}": add "canvas": "dark" or "light" to normalize every surface to its family canvas.`,
    );
  }
  if (!validateThemeJson.Check(json)) {
    const errors = Array.from(validateThemeJson.Errors(json));
    const missingColors = new Set<string>();
    const otherErrors: string[] = [];

    for (const error of errors) {
      if (error.keyword === "required" && error.instancePath === "/colors") {
        const requiredProperties = (error.params as { requiredProperties?: string[] })
          .requiredProperties;
        for (const requiredProperty of requiredProperties ?? []) {
          missingColors.add(requiredProperty);
        }
        continue;
      }

      const errorPath = error.instancePath || "/";
      otherErrors.push(`  - ${errorPath}: ${error.message}`);
    }

    let errorMessage = `Invalid theme "${label}":\n`;
    if (missingColors.size > 0) {
      errorMessage += "\nMissing required color tokens:\n";
      errorMessage += Array.from(missingColors)
        .toSorted()
        .map((color) => `  - ${color}`)
        .join("\n");
      errorMessage += '\n\nPlease add these colors to your theme\'s "colors" object.';
      errorMessage += "\nSee the built-in themes (dark.json, light.json) for reference values.";
    }
    if (otherErrors.length > 0) {
      errorMessage += `\n\nOther errors:\n${otherErrors.join("\n")}`;
    }

    throw new Error(errorMessage);
  }

  const themeJson = json as ThemeJson;
  assertThemeNameIsValid(themeJson.name);
  // JSON Schema can distinguish a string from an index, but variable names are
  // intentionally open-ended. Resolve every reference while reporting the
  // source theme, so broken custom themes fail at load rather than later while
  // rendering or exporting a session.
  try {
    resolveThemeColors(withThemeColorFallbacks(themeJson.colors), themeJson.vars);
    if (themeJson.export !== undefined) {
      resolveThemeColors(themeJson.export, themeJson.vars);
    }
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid theme "${label}": ${detail}`, { cause: error });
  }
  return themeJson;
}

function parseThemeJsonContent(label: string, content: string): ThemeJson {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch (error: unknown) {
    throw new Error(
      `Failed to parse theme ${label}: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
  return parseThemeJson(label, json);
}

function loadThemeJson(name: string): ThemeJson {
  const builtinThemes = getBuiltinThemes();
  const builtinTheme = builtinThemes[name];
  if (builtinTheme !== undefined) {
    return builtinTheme;
  }
  const registeredTheme = registeredThemes.get(name);
  if (registeredTheme?.sourcePath) {
    const content = fs.readFileSync(registeredTheme.sourcePath, "utf-8");
    return parseThemeJsonContent(registeredTheme.sourcePath, content);
  }
  if (registeredTheme) {
    throw new Error(`Theme "${name}" does not have a source path for export`);
  }
  const themePath = resolveCustomThemePath(name);
  if (!fs.existsSync(themePath)) {
    throw new Error(`Theme not found: ${name}`);
  }
  const content = fs.readFileSync(themePath, "utf-8");
  return parseThemeJsonContent(name, content);
}

function createTheme(themeJson: ThemeJson, mode?: ColorMode, sourcePath?: string): Theme {
  const colorMode =
    mode ??
    (process.env["NO_COLOR"]
      ? "none"
      : getCapabilities().trueColor
        ? "truecolor"
        : (process.env["TERM"] ?? "").includes("256color")
          ? "256color"
          : "16color");
  const resolvedColors = resolveThemeColors(
    withThemeColorFallbacks(themeJson.colors),
    themeJson.vars,
  );
  const fgColors: Record<ThemeColor, string | number> = {} as Record<ThemeColor, string | number>;
  const bgColors: Record<ThemeBg, string | number> = {} as Record<ThemeBg, string | number>;
  const terminalBackground = themeJson.canvas === "dark" ? darkCanvas : lightCanvas;
  const bgColorKeys: Set<string> = new Set([
    "selectedBg",
    "userMessageBg",
    "customMessageBg",
    "toolPendingBg",
    "toolSuccessBg",
    "toolErrorBg",
  ]);
  for (const [key, value] of Object.entries(resolvedColors)) {
    if (bgColorKeys.has(key)) {
      bgColors[key as ThemeBg] = terminalBackground;
    } else {
      fgColors[key as ThemeColor] = value;
    }
  }
  bgColors.canvasBg = terminalBackground;
  bgColors.transcriptBg = terminalBackground;
  bgColors.panelBg = terminalBackground;
  bgColors.composerBg = terminalBackground;
  bgColors.footerBg = terminalBackground;
  bgColors.inputBg = terminalBackground;
  bgColors.cardBg = terminalBackground;
  return new Theme(fgColors, bgColors, colorMode, {
    name: themeJson.name,
    sourcePath,
  });
}

export function loadThemeFromPath(themePath: string, mode?: ColorMode): Theme {
  const content = fs.readFileSync(themePath, "utf-8");
  const themeJson = parseThemeJsonContent(themePath, content);
  return createTheme(themeJson, mode, themePath);
}

function loadTheme(name: string, mode?: ColorMode): Theme {
  const registeredTheme = registeredThemes.get(name);
  if (registeredTheme) {
    return registeredTheme;
  }
  const themeJson = loadThemeJson(name);
  return createTheme(themeJson, mode);
}

/**
 * Owned SyPi slugs culled as palette-identical duplicates (see
 * extensions/sypi-theme/recipes.ts). A profile pinning one still resolves to
 * the kept twin's palette instead of falling back to automatic selection.
 */
const CULLED_THEME_ALIASES: Readonly<Record<string, string>> = {
  "sypi-aerolith": "sypi-axis",
  "sypi-bracken": "sypi-boreal",
  "sypi-caesura": "sypi-cinder",
  "sypi-dovetail": "sypi-drift",
  "sypi-echelon": "sypi-emberline",
  "sypi-firn": "sypi-fathom",
  "sypi-gloam": "sypi-grove",
  "sypi-horizon": "sypi-halcyon",
  "sypi-isobar": "sypi-ion",
  "sypi-kestrel": "sypi-juniper",
  "sypi-lattice": "sypi-keystone",
  "sypi-morrow": "sypi-lumen",
  "sypi-nacre": "sypi-meridian",
  "sypi-orbital": "sypi-northstar",
  "sypi-palisade": "sypi-ochre",
  "sypi-quiver": "sypi-prairie",
  "sypi-radial": "sypi-quartz",
  "sypi-serein": "sypi-ripple",
  "sypi-traverse": "sypi-solstice",
  "sypi-tide": "slate",
};

export function getThemeByName(name: string): Theme | undefined {
  try {
    return loadTheme(name);
  } catch {
    const alias = CULLED_THEME_ALIASES[baseIdentity(name)];
    if (alias === undefined) return undefined;
    try {
      // The dark twin stands in for the existence check; appearance
      // resolution maps to the twin's own light file when needed.
      return loadTheme(alias);
    } catch {
      return undefined;
    }
  }
}

export type TerminalTheme = "dark" | "light";

function withoutCapabilitySuffix(name: string): string {
  return name.replace(/-(?:16|256)$/u, "");
}

/** Family/depth collapse without alias mapping — the key for culled-slug lookup. */
function baseIdentity(themeName: string): string {
  const name = withoutCapabilitySuffix(themeName);
  if (name === "light") return "dark";
  if (name.endsWith("-light-contrast")) {
    return `${name.slice(0, -"-light-contrast".length)}-contrast`;
  }
  return name.endsWith("-light") ? name.slice(0, -"-light".length) : name;
}

/** Collapse family and terminal-depth variants into one user-visible identity. */
export function themeIdentityName(themeName: string): string {
  return CULLED_THEME_ALIASES[baseIdentity(themeName)] ?? baseIdentity(themeName);
}

/** User-visible identities. Depth variants remain loadable but never become picker entries. */
export function visibleThemeIdentities(themeNames: readonly string[]): string[] {
  return [
    ...new Set(themeNames.filter((name) => !/-(?:16|256)$/u.test(name)).map(themeIdentityName)),
  ].toSorted((first, second) => first.localeCompare(second));
}

/** Resolve one identity to its light/dark file; color depth is quantized later by Theme. */
export function resolveThemeAppearance(
  identity: string,
  appearance: AppearanceMode,
  terminalTheme: TerminalTheme,
  availableThemes: readonly string[] = getAvailableThemes(),
): string | undefined {
  const family = appearance === "system" ? terminalTheme : appearance;
  const canonical = themeIdentityName(identity);
  const lightName =
    canonical === "dark"
      ? "light"
      : canonical.endsWith("-contrast")
        ? `${canonical.slice(0, -"-contrast".length)}-light-contrast`
        : `${canonical}-light`;
  const preferred = family === "light" ? lightName : canonical;
  if (availableThemes.includes(preferred)) return preferred;
  if (availableThemes.includes(canonical)) return canonical;
  if (availableThemes.includes(lightName)) return lightName;
  return undefined;
}

export function parseAutoThemeSetting(
  themeSetting: string | undefined,
): { lightTheme: string; darkTheme: string } | undefined {
  if (!themeSetting) return undefined;
  const slashIndex = themeSetting.indexOf("/");
  if (slashIndex === -1 || themeSetting.indexOf("/", slashIndex + 1) !== -1) {
    return undefined;
  }

  const lightTheme = themeSetting.slice(0, slashIndex).trim();
  const darkTheme = themeSetting.slice(slashIndex + 1).trim();
  if (!lightTheme || !darkTheme) {
    return undefined;
  }
  return { lightTheme, darkTheme };
}

export function resolveThemeSetting(
  themeSetting: string | undefined,
  terminalTheme: TerminalTheme,
): string | undefined {
  const autoTheme = parseAutoThemeSetting(themeSetting);
  if (autoTheme) {
    return terminalTheme === "light" ? autoTheme.lightTheme : autoTheme.darkTheme;
  }
  if (themeSetting?.includes("/")) return undefined;
  if (typeof themeSetting === "string") return themeSetting;
  return undefined;
}

export interface TerminalThemeDetection {
  theme: TerminalTheme;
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

function getAnsiColorLuminance(index: number): number {
  return getRgbColorLuminance(hexToRgb(ansi256ToHex(index)));
}

export function getThemeForRgbColor(rgb: RgbColor): TerminalTheme {
  return getRgbColorLuminance(rgb) >= 0.5 ? "light" : "dark";
}

export function detectTerminalBackgroundFromEnv(
  options: TerminalThemeDetectionOptions = {},
): TerminalThemeDetection {
  const env = options.env ?? process.env;
  const colorfgbg = env["COLORFGBG"] || "";
  const bg = getColorFgBgBackgroundIndex(colorfgbg);
  if (bg !== undefined) {
    return {
      theme: getAnsiColorLuminance(bg) >= 0.5 ? "light" : "dark",
      source: "COLORFGBG",
      detail: `background color index ${bg}`,
      confidence: "high",
    };
  }

  return {
    theme: "dark",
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
}: TerminalAutoThemeDetectionOptions): Promise<TerminalTheme> {
  try {
    const colorScheme = await ui.queryTerminalColorScheme?.({ timeoutMs });
    if (colorScheme) return colorScheme;
  } catch {
    // Fall back to OSC 11 / COLORFGBG detection when color-scheme DSR is unsupported.
  }
  return (await detectTerminalBackgroundTheme({ ui, timeoutMs, env })).theme;
}

export function selectBuiltinTheme(
  env: NodeJS.ProcessEnv,
  trueColor: boolean,
  available: readonly string[] = Object.keys(getBuiltinThemes()),
): string {
  const base =
    detectTerminalBackgroundFromEnv({ env }).theme === "light" ? "synthryn-light" : DEFAULT_THEME;
  const name = trueColor
    ? base
    : (env["TERM"] ?? "").includes("256color")
      ? `${base}-256`
      : `${base}-16`;
  return available.includes(name) ? name : DEFAULT_THEME;
}

export function getDefaultTheme(): string {
  return selectBuiltinTheme(process.env, getCapabilities().trueColor);
}

// ============================================================================
// Global Theme Instance
// ============================================================================

// Use globalThis to share theme across module loaders (tsx + jiti in dev mode)
const THEME_KEY = Symbol.for("@synthryn/sypi-coding-agent:theme");

// Export theme as a getter that reads from globalThis
// This ensures all module instances (tsx, jiti) see the same theme
export const theme: Theme = new Proxy({} as Theme, {
  get(_target, prop) {
    const t = (globalThis as Record<symbol, Theme>)[THEME_KEY];
    if (!t) throw new Error("Theme not initialized. Call initTheme() first.");
    return (t as unknown as Record<string | symbol, unknown>)[prop];
  },
});

function setGlobalTheme(t: Theme): void {
  (globalThis as Record<symbol, Theme>)[THEME_KEY] = t;
}

let currentThemeName: string | undefined;
let themeWatcher: fs.FSWatcher | undefined;
let themeReloadTimer: NodeJS.Timeout | undefined;
let onThemeChangeCallback: (() => void) | undefined;
const registeredThemes = new Map<string, Theme>();

export function setRegisteredThemes(themes: Theme[]): void {
  registeredThemes.clear();
  for (const registeredTheme of themes) {
    if (registeredTheme.name) {
      assertThemeNameIsValid(registeredTheme.name);
      registeredThemes.set(registeredTheme.name, registeredTheme);
    }
  }
}

export function initTheme(themeName?: string, enableWatcher: boolean = false): void {
  const name = themeName ?? getDefaultTheme();
  currentThemeName = name;
  try {
    setGlobalTheme(loadTheme(name));
    if (enableWatcher) {
      startThemeWatcher();
    }
  } catch {
    // Theme is invalid - fall back to the shipped default silently
    currentThemeName = DEFAULT_THEME;
    setGlobalTheme(loadTheme(DEFAULT_THEME));
    // Don't start watcher for fallback theme
  }
}

export function setTheme(
  name: string,
  enableWatcher: boolean = false,
): { success: boolean; error?: string } {
  currentThemeName = name;
  try {
    setGlobalTheme(loadTheme(name));
    if (enableWatcher) {
      startThemeWatcher();
    }
    if (onThemeChangeCallback) {
      onThemeChangeCallback();
    }
    return { success: true };
  } catch (error) {
    // Theme is invalid - fall back to the shipped default
    currentThemeName = DEFAULT_THEME;
    setGlobalTheme(loadTheme(DEFAULT_THEME));
    // Don't start watcher for fallback theme
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export function setThemeInstance(themeInstance: Theme): void {
  setGlobalTheme(themeInstance);
  currentThemeName = "<in-memory>";
  stopThemeWatcher(); // Can't watch a direct instance
  if (onThemeChangeCallback) {
    onThemeChangeCallback();
  }
}

export function onThemeChange(callback: () => void): void {
  onThemeChangeCallback = callback;
}

function startThemeWatcher(): void {
  stopThemeWatcher();

  // Only watch custom themes.
  if (!currentThemeName || currentThemeName in getBuiltinThemes()) {
    return;
  }

  const customThemesDir = getCustomThemesDir();
  const watchedThemeName = currentThemeName;
  const watchedFileName = `${watchedThemeName}.json`;
  // A registered theme reaches here without passing through loadThemeJson, so
  // the name is contained here too; an uncontainable one is simply not watched.
  let themeFile: string;
  try {
    themeFile = resolveCustomThemePath(watchedThemeName);
  } catch {
    return;
  }

  // Only watch if the file exists
  if (!fs.existsSync(themeFile)) {
    return;
  }

  const scheduleReload = () => {
    if (themeReloadTimer) {
      clearTimeout(themeReloadTimer);
    }
    themeReloadTimer = setTimeout(() => {
      themeReloadTimer = undefined;

      // Ignore stale timers after switching themes or stopping the watcher
      if (currentThemeName !== watchedThemeName) {
        return;
      }

      // Keep the last successfully loaded theme active if the file is temporarily missing
      if (!fs.existsSync(themeFile)) {
        return;
      }

      try {
        // Reload the theme from disk and refresh the registry cache
        const reloadedTheme = loadThemeFromPath(themeFile);
        registeredThemes.set(watchedThemeName, reloadedTheme);
        setGlobalTheme(reloadedTheme);
        // Notify callback (to invalidate UI)
        if (onThemeChangeCallback) {
          onThemeChangeCallback();
        }
      } catch {
        // Ignore errors (file might be in invalid state while being edited)
      }
    }, 100);
  };

  themeWatcher =
    watchWithErrorHandler(
      customThemesDir,
      (_eventType, filename) => {
        if (currentThemeName !== watchedThemeName) {
          return;
        }
        if (!filename) {
          scheduleReload();
          return;
        }
        if (filename !== watchedFileName) {
          return;
        }
        scheduleReload();
      },
      () => {
        closeWatcher(themeWatcher);
        themeWatcher = undefined;
      },
    ) ?? undefined;
}

export function stopThemeWatcher(): void {
  if (themeReloadTimer) {
    clearTimeout(themeReloadTimer);
    themeReloadTimer = undefined;
  }
  closeWatcher(themeWatcher);
  themeWatcher = undefined;
}

// ============================================================================
// HTML Export Helpers
// ============================================================================

function cubeChannelHex(n: number): string {
  return (n === 0 ? 0 : 55 + n * 40).toString(16).padStart(2, "0");
}

/**
 * Convert an ANSI 256-color index to a hex color.
 * Indices 0-15: basic colors (approximate common terminal values)
 * Indices 16-231: 6x6x6 color cube
 * Indices 232-255: grayscale ramp
 */
function ansi256ToHex(index: number): string {
  // Basic colors (0-15) - approximate common terminal values
  const basicColors = [
    "#000000",
    "#800000",
    "#008000",
    "#808000",
    "#000080",
    "#800080",
    "#008080",
    "#c0c0c0",
    "#808080",
    "#ff0000",
    "#00ff00",
    "#ffff00",
    "#0000ff",
    "#ff00ff",
    "#00ffff",
    "#ffffff",
  ];
  if (index < 16) {
    const color = basicColors[index];
    if (color !== undefined) return color;
    throw new Error(`Invalid ANSI color index: ${index}`);
  }

  // Color cube (16-231): 6x6x6 = 216 colors
  if (index < 232) {
    const cubeIndex = index - 16;
    const r = Math.floor(cubeIndex / 36);
    const g = Math.floor((cubeIndex % 36) / 6);
    const b = cubeIndex % 6;
    return `#${cubeChannelHex(r)}${cubeChannelHex(g)}${cubeChannelHex(b)}`;
  }

  // Grayscale (232-255): 24 shades
  const gray = 8 + (index - 232) * 10;
  const grayHex = gray.toString(16).padStart(2, "0");
  return `#${grayHex}${grayHex}${grayHex}`;
}

/**
 * Get resolved theme colors as CSS-compatible hex strings.
 * Used by HTML export to generate CSS custom properties.
 */
export function getResolvedThemeColors(themeName?: string): Record<string, string> {
  const name = themeName ?? currentThemeName ?? getDefaultTheme();
  const isLight = name === "light";
  const themeJson = loadThemeJson(name);
  const resolved = resolveThemeColors(withThemeColorFallbacks(themeJson.colors), themeJson.vars);

  // Default text color for empty values (terminal uses default fg color)
  const defaultText = isLight ? "#000000" : "#e5e5e7";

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
 */
export function isLightTheme(themeName?: string): boolean {
  // Currently just check the name - could be extended to analyze colors
  return themeName === "light";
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
  const name = themeName ?? currentThemeName ?? getDefaultTheme();
  try {
    const themeJson = loadThemeJson(name);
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

// ============================================================================
// TUI Helpers
// ============================================================================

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
    return code.split("\n");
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
    highlightCode: (code: string, lang?: string): string[] => {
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
    },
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
    label: (text: string, selected: boolean) => (selected ? theme.fg("accent", text) : text),
    value: (text: string, selected: boolean) =>
      selected ? theme.fg("accent", text) : theme.fg("muted", text),
    description: (text: string) => theme.fg("dim", text),
    cursor: theme.fg("accent", "→ "),
    hint: (text: string) => theme.fg("dim", text),
  };
}
