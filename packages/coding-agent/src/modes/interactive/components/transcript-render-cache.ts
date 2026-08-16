import {
  type Component,
  virtualizedLinesFromArray,
  type VirtualizedLines,
} from "@synthryn/sypi-tui";

/** Cached row layout plus prefix offsets for logarithmic visible-window lookup. */
export interface TranscriptLineIndex {
  readonly columns: number;
  readonly layouts: Array<VirtualizedLines>;
  /** One extra entry stores the total after the final row. */
  readonly offsets: number[];
  readonly totalRows: number;
}

/** Only the lines and row ownership needed by the current terminal window. */
export interface TranscriptRenderWindow {
  readonly startRow: number;
  readonly lines: readonly string[];
  readonly lineRows: readonly number[];
}

export class TranscriptRenderCache {
  private static readonly PAINT_LIMIT = 512;
  private static readonly MAX_COLUMN_ENTRIES = 3;
  private readonly rowLayouts = new Map<Component, Map<number, VirtualizedLines>>();
  private readonly paintedLines = new Map<string, string>();

  clear(): void {
    this.rowLayouts.clear();
    this.paintedLines.clear();
  }

  deleteRow(component: Component): void {
    this.rowLayouts.delete(component);
  }

  getRow(component: Component, columns: number): VirtualizedLines | undefined {
    return this.rowLayouts.get(component)?.get(columns);
  }

  setRow(component: Component, columns: number, lines: VirtualizedLines | readonly string[]): void {
    const layouts = this.rowLayouts.get(component) ?? new Map<number, VirtualizedLines>();
    if (!layouts.has(columns) && layouts.size >= TranscriptRenderCache.MAX_COLUMN_ENTRIES) {
      const oldest = layouts.keys().next().value;
      if (oldest !== undefined) layouts.delete(oldest);
    }
    layouts.set(columns, "lineAt" in lines ? lines : virtualizedLinesFromArray(lines));
    this.rowLayouts.set(component, layouts);
  }

  paintLine(line: string, columns: number, paint: () => string): string {
    const key = `${columns}\u0000${line}`;
    const cached = this.paintedLines.get(key);
    if (cached !== undefined) return cached;

    const painted = paint();
    if (this.paintedLines.size >= TranscriptRenderCache.PAINT_LIMIT) {
      const oldest = this.paintedLines.keys().next().value;
      if (oldest !== undefined) this.paintedLines.delete(oldest);
    }
    this.paintedLines.set(key, painted);
    return painted;
  }
}
