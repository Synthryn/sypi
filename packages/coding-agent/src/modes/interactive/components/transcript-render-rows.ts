import {
  clampLines,
  type Component,
  type PointerIntent,
  type RenderContext,
} from "@synthryn/sypi-tui";
import type { TranscriptRenderCache } from "./transcript-render-cache.ts";
import { isTranscriptExpandable, type TranscriptExpandable } from "./transcript-selection.ts";

export interface TranscriptRenderableRow {
  readonly component: Component;
  readonly state: "settled" | "live" | "final" | "late-result";
}

export function renderTranscriptRows(options: {
  readonly rows: readonly TranscriptRenderableRow[];
  readonly columns: number;
  readonly context: RenderContext | undefined;
  readonly renderCache: TranscriptRenderCache;
  readonly onSurfacePointer: (intent: PointerIntent) => void;
  readonly onExpandablePointer: (
    component: Component & TranscriptExpandable,
    lineStart: number,
    intent: PointerIntent,
  ) => void;
  readonly setRendered: (lines: string[], lineRows: number[]) => void;
}): string[] {
  const lines: string[] = [];
  const lineRows: number[] = [];
  const expandableRows: Array<{
    readonly component: Component & TranscriptExpandable;
    readonly lineStart: number;
    readonly lineCount: number;
  }> = [];
  for (const [index, row] of options.rows.entries()) {
    const lineStart = lines.length;
    const childContext = options.context?.offset(lines.length);
    const stable = row.state !== "live";
    const rowCache = stable
      ? options.renderCache.getRow(row.component, options.columns)
      : undefined;
    const rendered =
      rowCache === undefined
        ? clampLines(row.component.render(options.columns, childContext), options.columns)
        : Array.from(
            { length: rowCache.length },
            (_, lineIndex) => rowCache.lineAt(lineIndex) ?? "",
          );
    if (options.context === undefined && stable && rowCache === undefined) {
      options.renderCache.setRow(row.component, options.columns, rendered);
    }
    for (const line of rendered) {
      lines.push(line);
      lineRows.push(index);
    }
    if (rendered.length > 0 && isTranscriptExpandable(row.component)) {
      expandableRows.push({
        component: row.component,
        lineStart,
        lineCount: rendered.length,
      });
    }
  }
  if (lines.length > 0) {
    options.context?.publish({
      id: "transcript-select-surface",
      captureKey: "transcript-select-surface",
      column: 0,
      row: 0,
      width: options.columns,
      height: lines.length,
      clickOnly: true,
      supportsDrag: true,
      textSelectionSurface: true,
      handlePointer: options.onSurfacePointer,
    });
    for (const [regionIndex, row] of expandableRows.entries()) {
      options.context?.publish({
        id: `transcript-expand-${regionIndex}`,
        captureKey: `transcript-expand-${regionIndex}`,
        column: 0,
        row: row.lineStart,
        width: options.columns,
        height: row.lineCount,
        clickOnly: true,
        supportsDrag: true,
        handlePointer: (intent) =>
          options.onExpandablePointer(row.component, row.lineStart, intent),
      });
    }
  }
  options.setRendered(lines, lineRows);
  return lines;
}
