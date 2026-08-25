import type { Component } from "../tui.ts";
import {
  applyBackgroundToLine,
  extractAnsiCode,
  visibleWidth,
  wrapTextWithAnsi,
} from "../utils.ts";
import { virtualizedLinesFromArray, type VirtualizedLines } from "../virtualized-lines.ts";

interface PhysicalTextLine {
  readonly start: number;
  readonly end: number;
  readonly outputStart: number;
  readonly outputLength: number;
  spans?: Uint32Array;
}

interface PhysicalTextLayout {
  readonly lines: PhysicalTextLine[];
  readonly naturalWidth: number;
}

function forEachPlainWrappedSpan(
  text: string,
  start: number,
  end: number,
  width: number,
  visit: (start: number, end: number) => void,
): void {
  if (start === end) {
    visit(start, end);
    return;
  }

  let currentStart = -1;
  let currentEnd = start;
  let currentLength = 0;

  const emitCurrent = (): void => {
    if (currentStart < 0) return;
    let trimmedEnd = currentEnd;
    while (trimmedEnd > currentStart && text[trimmedEnd - 1] === " ") trimmedEnd -= 1;
    visit(currentStart, trimmedEnd);
    currentStart = -1;
    currentEnd = start;
    currentLength = 0;
  };

  let tokenStart = start;
  while (tokenStart < end) {
    const whitespace = text[tokenStart] === " ";
    let tokenEnd = tokenStart + 1;
    while (tokenEnd < end && (text[tokenEnd] === " ") === whitespace) tokenEnd += 1;
    const tokenLength = tokenEnd - tokenStart;

    if (tokenLength > width && !whitespace) {
      emitCurrent();
      let chunkStart = tokenStart;
      while (chunkStart + width < tokenEnd) {
        visit(chunkStart, chunkStart + width);
        chunkStart += width;
      }
      currentStart = chunkStart;
      currentEnd = tokenEnd;
      currentLength = tokenEnd - chunkStart;
    } else if (currentLength + tokenLength > width && currentLength > 0) {
      emitCurrent();
      if (!whitespace) {
        currentStart = tokenStart;
        currentEnd = tokenEnd;
        currentLength = tokenLength;
      }
    } else {
      if (currentStart < 0) currentStart = tokenStart;
      currentEnd = tokenEnd;
      currentLength += tokenLength;
    }

    tokenStart = tokenEnd;
  }

  emitCurrent();
}

function isPlainAscii(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x0d) continue;
    if (code < 0x20 || code > 0x7e) return false;
  }
  return true;
}

function physicalTextLines(
  text: string,
  width: number,
  paddingY: number,
  paddingX: number,
  linePrefix: string,
  lineSuffix: string,
): PhysicalTextLayout {
  const lines: PhysicalTextLine[] = [];
  let lineStart = 0;
  let outputStart = paddingY;
  let naturalWidth = 0;

  const addLine = (lineEnd: number): void => {
    let outputLength = 0;
    let lineNaturalWidth = 0;
    forEachPlainWrappedSpan(text, lineStart, lineEnd, width, (spanStart, spanEnd) => {
      outputLength += 1;
      lineNaturalWidth = Math.max(lineNaturalWidth, spanEnd - spanStart);
    });
    naturalWidth = Math.max(
      naturalWidth,
      lineNaturalWidth + paddingX + visibleWidth(linePrefix) + visibleWidth(lineSuffix),
    );
    lines.push({ start: lineStart, end: lineEnd, outputStart, outputLength });
    outputStart += outputLength;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character !== "\n" && character !== "\r") continue;
    addLine(index);
    if (character === "\r" && text[index + 1] === "\n") index += 1;
    lineStart = index + 1;
  }
  addLine(text.length);
  return { lines, naturalWidth };
}

function simplePlainTextLines(
  text: string,
  width: number,
  paddingX: number,
  paddingY: number,
  linePrefix: string,
  lineSuffix: string,
  formatLine: (value: string, includeSuffix: boolean) => string,
  empty: string,
): VirtualizedLines | undefined {
  const starts: number[] = [];
  const ends: number[] = [];
  let lineStart = 0;
  let naturalWidth = 0;
  const chromeWidth = paddingX + visibleWidth(linePrefix) + visibleWidth(lineSuffix);

  const addLine = (lineEnd: number): boolean => {
    if (lineEnd - lineStart > width) return false;
    let trimmedEnd = lineEnd;
    while (trimmedEnd > lineStart && text[trimmedEnd - 1] === " ") trimmedEnd -= 1;
    starts.push(lineStart);
    ends.push(trimmedEnd);
    naturalWidth = Math.max(naturalWidth, trimmedEnd - lineStart + chromeWidth);
    return true;
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character !== "\n" && character !== "\r") continue;
    if (!addLine(index)) return undefined;
    if (character === "\r" && text[index + 1] === "\n") index += 1;
    lineStart = index + 1;
  }
  if (!addLine(text.length)) return undefined;

  const contentRows = starts.length;
  const length = paddingY + contentRows + paddingY;
  return {
    length,
    naturalWidth,
    lineAt: (index) => {
      if (index < 0 || index >= length) return undefined;
      if (index < paddingY || index >= paddingY + contentRows) return empty;
      const lineIndex = index - paddingY;
      const start = starts[lineIndex];
      const end = ends[lineIndex];
      return start === undefined || end === undefined
        ? empty
        : formatLine(text.slice(start, end), index === paddingY + contentRows - 1);
    },
  };
}

function lazyPlainTextLines(
  text: string,
  width: number,
  paddingX: number,
  paddingY: number,
  customBgFn: ((value: string) => string) | undefined,
  linePrefix = "",
  lineSuffix = "",
  transformLine: (value: string) => string = (value) => value,
): VirtualizedLines {
  const safeWidth = Math.max(0, Math.floor(width));
  const contentWidth = Math.max(1, safeWidth - paddingX * 2);
  const emptyLine = " ".repeat(safeWidth);
  const empty = customBgFn ? applyBackgroundToLine(emptyLine, safeWidth, customBgFn) : emptyLine;
  const formatLine = (value: string, includeSuffix: boolean): string => {
    const suffix = includeSuffix ? lineSuffix : "";
    const styled = transformLine(`${linePrefix}${value}${suffix}`);
    const withMargins = `${" ".repeat(paddingX)}${styled}${" ".repeat(paddingX)}`;
    if (customBgFn) return applyBackgroundToLine(withMargins, safeWidth, customBgFn);
    return withMargins + " ".repeat(Math.max(0, safeWidth - visibleWidth(withMargins)));
  };

  const simpleLines = simplePlainTextLines(
    text,
    contentWidth,
    paddingX,
    paddingY,
    linePrefix,
    lineSuffix,
    formatLine,
    empty,
  );
  if (simpleLines !== undefined) return simpleLines;

  const physicalLayout = physicalTextLines(
    text,
    contentWidth,
    paddingY,
    paddingX,
    linePrefix,
    lineSuffix,
  );
  const physicalLines = physicalLayout.lines;
  const contentRows = physicalLines.reduce((total, line) => total + line.outputLength, 0);
  const length = paddingY + contentRows + paddingY;

  return {
    length,
    naturalWidth: physicalLayout.naturalWidth,
    lineAt: (index) => {
      if (index < 0 || index >= length) return undefined;
      if (index < paddingY || index >= paddingY + contentRows) return empty;

      const contentIndex = index - paddingY;
      let low = 0;
      let high = physicalLines.length - 1;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const line = physicalLines[middle];
        if (line === undefined || line.outputStart + line.outputLength <= index) low = middle + 1;
        else high = middle;
      }
      const line = physicalLines[low];
      if (line === undefined) return empty;
      if (line.spans === undefined) {
        const spans = new Uint32Array(line.outputLength * 2);
        let spanIndex = 0;
        forEachPlainWrappedSpan(text, line.start, line.end, contentWidth, (spanStart, spanEnd) => {
          spans[spanIndex] = spanStart;
          spans[spanIndex + 1] = spanEnd;
          spanIndex += 2;
        });
        line.spans = spans;
      }
      const spanIndex = (contentIndex - (line.outputStart - paddingY)) * 2;
      if (spanIndex < 0 || spanIndex + 1 >= line.spans.length) return empty;
      const spanStart = line.spans[spanIndex] ?? 0;
      const spanEnd = line.spans[spanIndex + 1] ?? spanStart;
      return formatLine(text.slice(spanStart, spanEnd), index === paddingY + contentRows - 1);
    },
  };
}

interface SimpleAnsiEnvelope {
  readonly content: string;
  readonly prefix: string;
  readonly suffix: string;
}

function simpleAnsiEnvelope(text: string): SimpleAnsiEnvelope | undefined {
  let contentStart = 0;
  while (contentStart < text.length) {
    const ansi = extractAnsiCode(text, contentStart);
    if (ansi === null) break;
    contentStart += ansi.length;
  }

  let index = contentStart;
  let lastVisibleEnd = contentStart;
  while (index < text.length) {
    const ansi = extractAnsiCode(text, index);
    if (ansi !== null) {
      index += ansi.length;
      continue;
    }
    index += 1;
    lastVisibleEnd = index;
  }

  const contentEnd = lastVisibleEnd;
  index = contentStart;
  while (index < contentEnd) {
    const ansi = extractAnsiCode(text, index);
    if (ansi !== null) return undefined;
    index += 1;
  }

  return {
    content: text.slice(contentStart, contentEnd).replace(/\t/gu, "   "),
    prefix: text.slice(0, contentStart),
    suffix: text.slice(contentEnd),
  };
}

/**
 * Text component - displays multi-line text with word wrapping
 */
export class Text implements Component {
  private text: string;
  private paddingX: number; // Left/right padding
  private paddingY: number; // Top/bottom padding
  private customBgFn?: (text: string) => string;
  private customTextFn?: (text: string) => string;

  // Cache for rendered output
  private cachedText?: string;
  private cachedWidth?: number;
  private cachedLines?: string[];
  private readonly contentLineCache = new Map<number, VirtualizedLines>();

  constructor(
    text: string = "",
    paddingX: number = 1,
    paddingY: number = 1,
    customBgFn?: (text: string) => string,
    customTextFn?: (text: string) => string,
  ) {
    this.text = text;
    this.paddingX = paddingX;
    this.paddingY = paddingY;
    this.customBgFn = customBgFn;
    this.customTextFn = customTextFn;
  }

  setText(text: string): void {
    this.text = text;
    this.invalidate();
  }

  setCustomBgFn(customBgFn?: (text: string) => string): void {
    this.customBgFn = customBgFn;
    this.invalidate();
  }

  setCustomTextFn(customTextFn?: (text: string) => string): void {
    this.customTextFn = customTextFn;
    this.invalidate();
  }

  invalidate(): void {
    this.cachedText = undefined;
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
    this.contentLineCache.clear();
  }

  getContentLines(width: number): VirtualizedLines {
    const cacheWidth = Number.isFinite(width) ? Math.floor(width) : 0;
    const cached = this.contentLineCache.get(cacheWidth);
    if (cached !== undefined) return cached;
    const lines = this.buildContentLines(width);
    if (this.contentLineCache.size >= 3) {
      const oldest = this.contentLineCache.keys().next().value;
      if (oldest !== undefined) this.contentLineCache.delete(oldest);
    }
    this.contentLineCache.set(cacheWidth, lines);
    return lines;
  }

  private buildContentLines(width: number): VirtualizedLines {
    if (!this.text || this.text.trim() === "") {
      return virtualizedLinesFromArray(this.render(width));
    }
    const envelope = this.customTextFn === undefined ? simpleAnsiEnvelope(this.text) : undefined;
    if (this.customTextFn !== undefined) {
      const normalizedText = this.text.replace(/\t/gu, "   ");
      if (!isPlainAscii(normalizedText)) return virtualizedLinesFromArray(this.render(width));
      return lazyPlainTextLines(
        normalizedText,
        width,
        this.paddingX,
        this.paddingY,
        this.customBgFn,
        "",
        "",
        this.customTextFn,
      );
    }
    if (envelope === undefined) return virtualizedLinesFromArray(this.render(width));
    if (!isPlainAscii(envelope.content)) return virtualizedLinesFromArray(this.render(width));
    return lazyPlainTextLines(
      envelope.content,
      width,
      this.paddingX,
      this.paddingY,
      this.customBgFn,
      envelope.prefix,
      envelope.suffix,
    );
  }

  render(width: number): string[] {
    // Check cache
    if (this.cachedLines && this.cachedText === this.text && this.cachedWidth === width) {
      return this.cachedLines;
    }

    // Don't render anything if there's no actual text
    if (!this.text || this.text.trim() === "") {
      const result: string[] = [];
      this.cachedText = this.text;
      this.cachedWidth = width;
      this.cachedLines = result;
      return result;
    }

    // Replace tabs with 3 spaces
    const normalizedText = this.text.replace(/\t/g, "   ");

    // Calculate content width (subtract left/right margins)
    const contentWidth = Math.max(1, width - this.paddingX * 2);

    // Wrap text (this preserves ANSI codes but does NOT pad)
    const wrappedLines = wrapTextWithAnsi(normalizedText, contentWidth);

    // Add margins and background to each line
    const leftMargin = " ".repeat(this.paddingX);
    const rightMargin = " ".repeat(this.paddingX);
    const contentLines: string[] = [];

    for (const line of wrappedLines) {
      // Add margins
      const styledLine = this.customTextFn?.(line) ?? line;
      const lineWithMargins = leftMargin + styledLine + rightMargin;

      // Apply background if specified (this also pads to full width)
      if (this.customBgFn) {
        contentLines.push(applyBackgroundToLine(lineWithMargins, width, this.customBgFn));
      } else {
        // No background - just pad to width with spaces
        const visibleLen = visibleWidth(lineWithMargins);
        const paddingNeeded = Math.max(0, width - visibleLen);
        contentLines.push(lineWithMargins + " ".repeat(paddingNeeded));
      }
    }

    // Add top/bottom padding (empty lines)
    const emptyLine = " ".repeat(width);
    const emptyLines: string[] = [];
    for (let i = 0; i < this.paddingY; i++) {
      const line = this.customBgFn
        ? applyBackgroundToLine(emptyLine, width, this.customBgFn)
        : emptyLine;
      emptyLines.push(line);
    }

    const result = [...emptyLines, ...contentLines, ...emptyLines];

    // Update cache
    this.cachedText = this.text;
    this.cachedWidth = width;
    this.cachedLines = result;

    return result.length > 0 ? result : [""];
  }
}
