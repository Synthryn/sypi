import type { TuiInputEvent, TuiInputLayer } from "../input-authority.ts";
import { matchesKey } from "../keys.ts";
import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";
import type { VirtualizedLines } from "../virtualized-lines.ts";

const DEFAULT_TRACK = "│";
const DEFAULT_THUMB = "█";

export type ScrollbarMode = "always" | "auto" | "never";

export interface ScrollViewTheme {
  track?: (text: string) => string;
  thumb?: (text: string) => string;
}

export interface ScrollViewOptions {
  height: number;
  /** Auto shows the scrollbar only when the content exceeds the viewport. */
  scrollbar?: ScrollbarMode | boolean;
  theme?: ScrollViewTheme;
  trackChar?: string;
  thumbChar?: string;
  /** Marker used when a logical row exceeds the available columns. */
  ellipsis?: string;
}

export type ScrollViewContent = readonly string[] | VirtualizedLines;

export interface ScrollbarGeometry {
  readonly height: number;
  readonly maxOffset: number;
  readonly thumbSize: number;
  readonly travel: number;
}

export function scrollbarGeometry(contentRows: number, height: number): ScrollbarGeometry {
  const boundedHeight = Math.max(1, Math.floor(height));
  const boundedRows = Math.max(boundedHeight, Math.floor(contentRows));
  const maxOffset = boundedRows - boundedHeight;
  const thumbSize = Math.max(1, Math.floor((boundedHeight * boundedHeight) / boundedRows));
  return {
    height: boundedHeight,
    maxOffset,
    thumbSize,
    travel: boundedHeight - thumbSize,
  };
}

export function thumbStartForTopOffset(offset: number, geometry: ScrollbarGeometry): number {
  if (geometry.maxOffset === 0 || geometry.travel === 0) return 0;
  const topOffset = Math.max(0, Math.min(Math.floor(offset), geometry.maxOffset));
  return Math.round((topOffset / geometry.maxOffset) * geometry.travel);
}

export function topOffsetForThumbStart(start: number, geometry: ScrollbarGeometry): number {
  if (geometry.maxOffset === 0 || geometry.travel === 0) return 0;
  const thumbStart = Math.max(0, Math.min(Math.floor(start), geometry.travel));
  return Math.round((thumbStart / geometry.travel) * geometry.maxOffset);
}

export type { VirtualizedLines } from "../virtualized-lines.ts";

function isVirtualizedLines(content: ScrollViewContent): content is VirtualizedLines {
  return !Array.isArray(content);
}

interface ThumbRange {
  readonly end: number;
  readonly start: number;
}

function normalizeDimension(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function normalizeScrollbarMode(value: ScrollViewOptions["scrollbar"]): ScrollbarMode {
  if (value === true) return "auto";
  if (value === false) return "never";
  return value ?? "auto";
}

function singleColumnGlyph(value: string | undefined, fallback: string): string {
  const candidate = Array.from(value ?? "")[0];
  return candidate !== undefined && visibleWidth(candidate) === 1 ? candidate : fallback;
}

/** Fixed-height, top-anchored viewport over caller-rendered logical rows. */
export class ScrollView implements Component {
  private lines: ScrollViewContent;
  private height: number;
  private offset = 0;
  private scrollbar: ScrollbarMode;
  private readonly track: (text: string) => string;
  private readonly thumb: (text: string) => string;
  private readonly trackChar: string;
  private readonly thumbChar: string;
  private readonly ellipsis: string;
  readonly inputLayer: TuiInputLayer;

  constructor(lines: ScrollViewContent, options: ScrollViewOptions) {
    this.lines = Array.isArray(lines) ? [...lines] : lines;
    this.height = normalizeDimension(options.height);
    this.scrollbar = normalizeScrollbarMode(options.scrollbar);
    this.track = options.theme?.track ?? ((text) => text);
    this.thumb = options.theme?.thumb ?? ((text) => text);
    this.trackChar = singleColumnGlyph(options.trackChar, DEFAULT_TRACK);
    this.thumbChar = singleColumnGlyph(options.thumbChar, DEFAULT_THUMB);
    this.ellipsis = options.ellipsis ?? "…";
    this.inputLayer = {
      pointerPolicy: "none",
      handleInput: (event) => this.handleTypedInput(event),
    };
  }

  get scrollOffset(): number {
    return this.offset;
  }

  get maxScrollOffset(): number {
    return Math.max(0, this.lines.length - this.height);
  }

  setLines(lines: ScrollViewContent): void {
    this.lines = Array.isArray(lines) ? [...lines] : lines;
    this.clampOffset();
  }

  setHeight(height: number): void {
    this.height = normalizeDimension(height);
    this.clampOffset();
  }

  setScrollbar(scrollbar: ScrollViewOptions["scrollbar"]): void {
    this.scrollbar = normalizeScrollbarMode(scrollbar);
  }

  setScrollOffset(offset: number): void {
    this.offset = Number.isFinite(offset) ? Math.trunc(offset) : 0;
    this.clampOffset();
  }

  scrollBy(delta: number): void {
    const distance = Number.isFinite(delta) ? Math.trunc(delta) : 0;
    this.setScrollOffset(this.offset + distance);
  }

  scrollToStart(): void {
    this.offset = 0;
  }

  scrollToEnd(): void {
    this.offset = this.maxScrollOffset;
  }

  /** Apply standard viewport navigation and report whether the key was consumed. */
  handleKey(data: string): boolean {
    if (matchesKey(data, "up")) {
      this.scrollBy(-1);
    } else if (matchesKey(data, "down")) {
      this.scrollBy(1);
    } else if (matchesKey(data, "pageUp")) {
      this.scrollBy(-this.pageSize);
    } else if (matchesKey(data, "pageDown")) {
      this.scrollBy(this.pageSize);
    } else if (matchesKey(data, "home")) {
      this.scrollToStart();
    } else if (matchesKey(data, "end")) {
      this.scrollToEnd();
    } else {
      return false;
    }
    return true;
  }

  handleInput(data: string): void {
    this.handleKey(data);
  }

  invalidate(): void {}

  render(width: number): string[] {
    this.clampOffset();
    if (this.height === 0) return [];

    const columns = normalizeDimension(width);
    const showScrollbar = columns > 0 && this.shouldShowScrollbar;
    const contentWidth = Math.max(0, columns - (showScrollbar ? 1 : 0));
    const thumbRange = showScrollbar ? this.getThumbRange() : undefined;
    const rendered: string[] = [];

    for (let row = 0; row < this.height; row += 1) {
      const line = this.lineAt(this.offset + row);
      const content = truncateToWidth(line, contentWidth, this.ellipsis, showScrollbar);
      if (!showScrollbar) {
        rendered.push(content);
        continue;
      }

      const inThumb = thumbRange !== undefined && row >= thumbRange.start && row < thumbRange.end;
      const glyph = inThumb
        ? this.styleScrollbarGlyph(this.thumb(this.thumbChar), this.thumbChar)
        : this.styleScrollbarGlyph(this.track(this.trackChar), this.trackChar);
      rendered.push(`${content}${glyph}`);
    }

    return rendered;
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private get pageSize(): number {
    return Math.max(1, this.height - 1);
  }

  private clampOffset(): void {
    this.offset = Math.max(0, Math.min(this.offset, this.maxScrollOffset));
  }

  private lineAt(index: number): string {
    if (isVirtualizedLines(this.lines)) return this.lines.lineAt(index) ?? "";
    return this.lines[index] ?? "";
  }

  private get shouldShowScrollbar(): boolean {
    if (this.scrollbar === "never") return false;
    if (this.scrollbar === "always") return true;
    return this.lines.length > this.height;
  }

  private getThumbRange(): ThumbRange {
    if (this.height === 0 || this.lines.length === 0) return { start: 0, end: 0 };
    const geometry = scrollbarGeometry(this.lines.length, this.height);
    const start = thumbStartForTopOffset(this.offset, geometry);
    return {
      start,
      end: start + geometry.thumbSize,
    };
  }

  private styleScrollbarGlyph(styled: string, fallback: string): string {
    return visibleWidth(styled) === 1 ? styled : fallback;
  }
}
