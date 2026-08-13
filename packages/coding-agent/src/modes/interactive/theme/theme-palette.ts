import type { RgbColor } from "@synthryn/sypi-tui";
import { type Static, Type } from "typebox";
import { ansi256ToHex, truecolorBg, truecolorFg } from "./ansi-palette.ts";

export const ColorValueSchema = Type.Union([
  Type.String(), // hex "#ff0000", var ref "primary", or empty ""
  Type.Integer({ minimum: 0, maximum: 255 }), // 256-color index
]);

export type ColorValue = Static<typeof ColorValueSchema>;

export const darkCanvas = "#15121f";

/** Respect NO_COLOR's presence-based opt-out while allowing an explicitly empty value. */
export function isNoColorEnabled(environment: NodeJS.ProcessEnv = process.env): boolean {
  const value = environment["NO_COLOR"];
  return value !== undefined && value !== "";
}

/** Keep the shared canvas and lifted cards dark even when a custom file is wrong. */
export function isDarkSurface(value: string | number): boolean {
  const hex = typeof value === "number" ? ansi256ToHex(value) : value;
  if (!/^#[0-9a-f]{6}$/iu.test(hex)) return false;
  const { r, g, b } = hexToRgb(hex);
  const luminance =
    0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
  return luminance <= 0.12;
}

function linearChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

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

export type ColorMode = "truecolor" | "256color" | "16color" | "none";

export function hexToRgb(hex: string): { r: number; g: number; b: number } {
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

export function terminalRgb(color: string | number, mode: ColorMode): RgbColor | undefined {
  if (mode === "none" || mode === "16color" || color === "") return undefined;
  if (typeof color === "number") {
    if (color < 16) return undefined;
    return hexToRgb(ansi256ToHex(color));
  }
  if (!color.startsWith("#")) throw new Error(`Invalid color value: ${color}`);
  if (mode === "truecolor") return hexToRgb(color);
  return hexToRgb(ansi256ToHex(hexTo256(color)));
}

export function fgAnsi(color: string | number, mode: ColorMode): string {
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
      return truecolorFg(r, g, b);
    }
    const { r, g, b } = hexToRgb(color);
    const index = mode === "16color" ? rgbTo16(r, g, b) : hexTo256(color);
    return mode === "16color"
      ? `\x1b[${index < 8 ? 30 + index : 90 + index - 8}m`
      : `\x1b[38;5;${index}m`;
  }
  throw new Error(`Invalid color value: ${color}`);
}

export function bgAnsi(color: string | number, mode: ColorMode): string {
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
      return truecolorBg(r, g, b);
    }
    const { r, g, b } = hexToRgb(color);
    const index = mode === "16color" ? rgbTo16(r, g, b) : hexTo256(color);
    return mode === "16color"
      ? `\x1b[${index < 8 ? 40 + index : 100 + index - 8}m`
      : `\x1b[48;5;${index}m`;
  }
  throw new Error(`Invalid color value: ${color}`);
}

export function resolveVarRefs(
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

export function resolveThemeColors<T extends Record<string, ColorValue>>(
  colors: T,
  vars: Record<string, ColorValue> = {},
): Record<keyof T, string | number> {
  const resolved: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(colors)) {
    resolved[key] = resolveVarRefs(value, vars);
  }
  return resolved as Record<keyof T, string | number>;
}

export function withThemeColorFallbacks<
  T extends { thinkingXhigh: ColorValue; thinkingMax?: ColorValue },
>(colors: T): T & { thinkingMax: ColorValue } {
  return { ...colors, thinkingMax: colors.thinkingMax ?? colors.thinkingXhigh };
}
