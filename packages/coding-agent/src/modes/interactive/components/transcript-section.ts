import { clampLines, visibleWidth, wrapTextWithAnsi, type Component } from "@synthryn/sypi-tui";
import { frameCard } from "../../../core/tui/card.ts";
import type { Foreground } from "../../../core/tui/span.ts";
import { theme, type Theme, type ThemeColor } from "../theme/theme.ts";

const DEFAULT_MAX_WIDTH = 72;
const MIN_SECTION_WIDTH = 20;

export type TranscriptSectionTheme = Pick<Theme, "bold" | "fg">;

export interface TranscriptSectionOptions {
  readonly label: string;
  readonly lines: readonly string[];
  readonly borderColor: ThemeColor;
  readonly maxWidth?: number;
  readonly theme?: TranscriptSectionTheme;
}

function safeWidth(width: number): number {
  return Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
}

function logicalLines(lines: readonly string[]): string[] {
  return lines.flatMap((line) => line.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n"));
}

/** A single-chrome transcript boundary; callers provide content lines, never framed children. */
export class TranscriptSection implements Component {
  private label: string;
  private lines: readonly string[];
  private borderColor: ThemeColor;
  private readonly maxWidth: number;
  private readonly sectionTheme: TranscriptSectionTheme;

  constructor(options: TranscriptSectionOptions) {
    this.label = options.label;
    this.lines = options.lines;
    this.borderColor = options.borderColor;
    this.maxWidth = safeWidth(options.maxWidth ?? DEFAULT_MAX_WIDTH);
    this.sectionTheme = options.theme ?? theme;
  }

  setLabel(label: string): void {
    this.label = label;
  }

  setLines(lines: readonly string[]): void {
    this.lines = lines;
  }

  setBorderColor(borderColor: ThemeColor): void {
    this.borderColor = borderColor;
  }

  invalidate(): void {}

  render(rawWidth: number): string[] {
    const viewportWidth = safeWidth(rawWidth);
    const content = logicalLines(this.lines);
    const label = this.label.replaceAll(/\s+/g, " ").trim();
    const naturalWidth = Math.max(
      MIN_SECTION_WIDTH,
      visibleWidth(label) + 6,
      ...content.map((line) => visibleWidth(line) + 4),
    );
    const sectionWidth = Math.min(viewportWidth, this.maxWidth, naturalWidth);
    const innerWidth = Math.max(1, sectionWidth - 4);
    const body = content.flatMap((line) => wrapTextWithAnsi(line, innerWidth));
    const border: Foreground = (_foreground, text) => this.sectionTheme.fg(this.borderColor, text);
    const header = this.sectionTheme.bold(this.sectionTheme.fg(this.borderColor, label));

    return clampLines(frameCard(header, body, undefined, sectionWidth, border), viewportWidth);
  }
}
