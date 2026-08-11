import type { TuiInputEvent, TuiInputLayer } from "../input-authority.ts";
import { matchesKey } from "../keys.ts";
import type { Component } from "../tui.ts";
import { truncateToWidth, visibleWidth } from "../utils.ts";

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
  private lines: string[];
  private height: number;
  private offset = 0;
  private scrollbar: ScrollbarMode;
  private readonly track: (text: string) => string;
  private readonly thumb: (text: string) => string;
  private readonly trackChar: string;
  private readonly thumbChar: string;
  private readonly ellipsis: string;
  readonly inputLayer: TuiInputLayer;

  constructor(lines: readonly string[], options: ScrollViewOptions) {
    this.lines = [...lines];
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

  setLines(lines: readonly string[]): void {
    this.lines = [...lines];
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
      const line = this.lines[this.offset + row] ?? "";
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

  private get shouldShowScrollbar(): boolean {
    if (this.scrollbar === "never") return false;
    if (this.scrollbar === "always") return true;
    return this.lines.length > this.height;
  }

  private getThumbRange(): ThumbRange {
    if (this.height === 0 || this.lines.length === 0) return { start: 0, end: 0 };
    if (this.lines.length <= this.height) return { start: 0, end: this.height };

    const size = Math.max(1, Math.floor((this.height * this.height) / this.lines.length));
    const travel = this.height - size;
    const start = Math.round((this.offset / this.maxScrollOffset) * travel);
    return { start, end: start + size };
  }

  private styleScrollbarGlyph(styled: string, fallback: string): string {
    return visibleWidth(styled) === 1 ? styled : fallback;
  }
}
