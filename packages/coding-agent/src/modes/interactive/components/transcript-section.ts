import {
  clampLines,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  mapVirtualizedLines,
  virtualizedLinesFromArray,
  type Component,
  type VirtualizedLines,
} from "@synthryn/sypi-tui";
import { frameCard } from "../../../core/tui/card.ts";
import type { Foreground } from "../../../core/tui/span.ts";
import { theme, type Theme, type ThemeColor } from "../theme/theme.ts";

const DEFAULT_MAX_WIDTH = 72;
const MIN_SECTION_WIDTH = 20;

export type TranscriptSectionTheme = Pick<Theme, "bold" | "fg">;

export interface TranscriptSectionOptions {
  readonly label: string;
  readonly lines?: readonly string[];
  readonly content?: Component;
  readonly contentPrefix?: string;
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
  private readonly content: Component | undefined;
  private readonly contentPrefix: string;
  private borderColor: ThemeColor;
  private readonly maxWidth: number;
  private readonly sectionTheme: TranscriptSectionTheme;
  private cachedWidth: number | undefined;
  private cachedLines: string[] | undefined;

  constructor(options: TranscriptSectionOptions) {
    this.label = options.label;
    this.lines = options.lines ?? [];
    this.content = options.content;
    this.contentPrefix = options.contentPrefix ?? "";
    this.borderColor = options.borderColor;
    this.maxWidth = safeWidth(options.maxWidth ?? DEFAULT_MAX_WIDTH);
    this.sectionTheme = options.theme ?? theme;
  }

  setLabel(label: string): void {
    this.label = label;
    this.invalidate();
  }

  setLines(lines: readonly string[]): void {
    this.lines = lines;
    this.invalidate();
  }

  setBorderColor(borderColor: ThemeColor): void {
    this.borderColor = borderColor;
    this.invalidate();
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }

  getContentLines(rawWidth: number): VirtualizedLines {
    const viewportWidth = safeWidth(rawWidth);
    const content = this.content === undefined ? logicalLines(this.lines) : undefined;
    const label = this.label.replaceAll(/\s+/g, " ").trim();
    const contentCandidateWidth = Math.max(1, this.maxWidth - 4 - visibleWidth(this.contentPrefix));
    let contentSource: VirtualizedLines | undefined;
    if (this.content !== undefined) {
      contentSource =
        this.content.getContentLines?.(contentCandidateWidth) ??
        virtualizedLinesFromArray(this.content.render(contentCandidateWidth));
    }
    const contentNaturalWidth = contentSource?.naturalWidth;
    const naturalWidth = Math.max(
      MIN_SECTION_WIDTH,
      visibleWidth(label) + 6,
      ...(content !== undefined
        ? content.map((line) => visibleWidth(line) + 4)
        : [
            contentNaturalWidth === undefined
              ? this.maxWidth
              : contentNaturalWidth + visibleWidth(this.contentPrefix) + 4,
          ]),
    );
    const sectionWidth = Math.min(viewportWidth, this.maxWidth, naturalWidth);
    const innerWidth = Math.max(1, sectionWidth - 4);
    const border: Foreground = (_foreground, text) => this.sectionTheme.fg(this.borderColor, text);
    const header = this.sectionTheme.bold(this.sectionTheme.fg(this.borderColor, label));
    const frame = frameCard(header, [], undefined, sectionWidth, border);
    const top = frame[0] ?? "";
    const bottom = frame.at(-1) ?? "";
    let body: VirtualizedLines;
    if (this.content !== undefined) {
      const contentWidth = Math.max(1, innerWidth - visibleWidth(this.contentPrefix));
      const source =
        contentWidth === contentCandidateWidth
          ? contentSource
          : (this.content.getContentLines?.(contentWidth) ??
            virtualizedLinesFromArray(this.content.render(contentWidth)));
      body = mapVirtualizedLines(
        source ?? virtualizedLinesFromArray([]),
        (line) => `${this.contentPrefix}${line.trimEnd()}`,
      );
    } else {
      const wrapped: Array<{
        readonly line: string;
        readonly outputStart: number;
        readonly outputLength: number;
        wrapped?: readonly string[];
      }> = [];
      let outputStart = 0;
      for (const line of content ?? []) {
        const outputLength = wrapTextWithAnsi(line, innerWidth).length;
        wrapped.push({ line, outputStart, outputLength });
        outputStart += outputLength;
      }
      body = {
        length: outputStart,
        lineAt: (index) => {
          if (index < 0 || index >= outputStart) return undefined;
          let low = 0;
          let high = wrapped.length - 1;
          while (low < high) {
            const middle = Math.floor((low + high) / 2);
            const item = wrapped[middle];
            if (item === undefined || item.outputStart + item.outputLength <= index)
              low = middle + 1;
            else high = middle;
          }
          const item = wrapped[low];
          if (item === undefined) return undefined;
          if (item.wrapped === undefined) item.wrapped = wrapTextWithAnsi(item.line, innerWidth);
          return item.wrapped[index - item.outputStart];
        },
      };
    }

    return {
      length: body.length + 2,
      lineAt: (index) => {
        if (index < 0 || index >= body.length + 2) return undefined;
        if (index === 0) return top;
        if (index === body.length + 1) return bottom;
        const raw = body.lineAt(index - 1);
        if (raw === undefined) return undefined;
        const shown = visibleWidth(raw) <= innerWidth ? raw : truncateToWidth(raw, innerWidth, "…");
        const padding = " ".repeat(Math.max(0, innerWidth - visibleWidth(shown)));
        return `${border("dim", "│ ")}${shown}${padding}${border("dim", " │")}`;
      },
    };
  }

  render(rawWidth: number): string[] {
    const viewportWidth = safeWidth(rawWidth);
    if (this.cachedLines !== undefined && this.cachedWidth === viewportWidth) {
      return [...this.cachedLines];
    }

    const source = this.getContentLines(viewportWidth);
    const rendered = clampLines(
      Array.from({ length: source.length }, (_, index) => source.lineAt(index) ?? ""),
      viewportWidth,
    );
    this.cachedWidth = viewportWidth;
    this.cachedLines = rendered;
    return [...rendered];
  }
}
