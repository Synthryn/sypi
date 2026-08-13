import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { truncateToWidth, visibleWidth, type RgbColor } from "@synthryn/sypi-tui";
import chalk from "chalk";
import { type Static, Type } from "typebox";
import { Compile } from "typebox/compile";
import type { SourceInfo } from "../../../core/source-info.ts";
import {
  bgAnsi,
  ColorValueSchema,
  fgAnsi,
  terminalRgb,
  THEME_SURFACE_ROLES,
  type ColorMode,
  type ThemeBg,
  type ThemeColor,
  type ThemeSurface,
} from "./theme-palette.ts";

const ThemeCanvasSchema = Type.Literal("dark");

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

export type ThemeJson = Static<typeof ThemeJsonSchema>;

export const validateThemeJson = Compile(ThemeJsonSchema);

export class Theme {
  readonly name: string | undefined;
  readonly sourcePath: string | undefined;
  sourceInfo: SourceInfo | undefined;
  private fgColors: Map<ThemeColor, string>;
  private bgColors: Map<ThemeBg, string>;
  private bgRgbColors: Map<ThemeBg, RgbColor | undefined>;
  private mode: ColorMode;
  private readonly baseForeground: string;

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
    const baseForeground = this.fgColors.get("text");
    if (baseForeground === undefined) throw new Error("Theme is missing its text foreground");
    this.baseForeground = baseForeground;
    this.bgColors = new Map();
    this.bgRgbColors = new Map();
    for (const [key, value] of Object.entries(bgColors) as [ThemeBg, string | number][]) {
      this.bgColors.set(key, bgAnsi(value, mode));
      this.bgRgbColors.set(key, terminalRgb(value, mode));
    }
  }

  fg(color: ThemeColor, text: string): string {
    const ansi = this.fgColors.get(color);
    if (ansi === undefined) throw new Error(`Unknown theme color: ${color}`);
    if (ansi === "") return text;
    let rearmed = text;
    if (ansi !== this.baseForeground) {
      rearmed = rearmed.replaceAll(this.baseForeground, ansi);
    }
    rearmed = rearmed
      .replaceAll("\x1b[0m", `\x1b[0m${ansi}`)
      .replaceAll("\x1b[39;49m", `\x1b[39;49m${ansi}`)
      .replaceAll("\x1b[39m", `\x1b[39m${ansi}`);
    return `${ansi}${rearmed}${this.baseForeground}`;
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
        : body
            .replaceAll("\x1b[0m", `\x1b[0m${ansi}${this.baseForeground}`)
            .replaceAll("\x1b[39;49m", `\x1b[39;49m${ansi}${this.baseForeground}`)
            .replaceAll("\x1b[39m", `\x1b[39m${this.baseForeground}`)
            .replaceAll("\x1b[49m", `\x1b[49m${ansi}`);
    return `${ansi}${this.baseForeground}${rearmed}\x1b[39m\x1b[49m`;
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

  getBgRgb(color: ThemeBg): RgbColor | undefined {
    const rgb = this.bgRgbColors.get(color);
    return rgb === undefined ? undefined : { ...rgb };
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
