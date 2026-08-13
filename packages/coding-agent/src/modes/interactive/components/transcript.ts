import {
  Container,
  Spacer,
  Text,
  type CancelClaim,
  type Component,
  type RenderContext,
  type VirtualizedLines,
  virtualizedLinesFromArray,
  clampLines,
  getKeybindings,
} from "@synthryn/sypi-tui";

import { ScrollFrame } from "../../../core/tui/scroll-frame.ts";
import { theme } from "../theme/theme.ts";
import { formatKeyText } from "./keybinding-hints.ts";
import {
  type TranscriptLineIndex,
  type TranscriptRenderWindow,
  TranscriptRenderCache,
} from "./transcript-render-cache.ts";
import {
  isTranscriptExpandable,
  TranscriptSelectionController,
  type TranscriptExpandable,
} from "./transcript-selection.ts";
import { renderTranscriptRows } from "./transcript-render-rows.ts";

export type TranscriptRowState = "settled" | "live" | "final" | "late-result";

export type TranscriptOutcome = "complete" | "interrupted" | "failed";

export interface TranscriptRow {
  readonly component: Component;
  readonly state: TranscriptRowState;
  readonly outcome?: TranscriptOutcome;
}

export interface TranscriptOpenRequest {
  readonly index: number;
  readonly row: TranscriptRow;
}

const EMPTY_TRANSCRIPT = "no messages yet — type a request and press enter";

function transcriptLegend(): readonly string[] {
  const selectionKey = getKeybindings().getKeys("tui.pointer.textSelection")[0];
  return selectionKey === undefined
    ? ["enter send", "esc cancel"]
    : ["enter send", "esc cancel", `${formatKeyText(selectionKey)} select text`];
}

function columnsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function transcriptViewportLines(
  currentIndex: () => TranscriptLineIndex | undefined,
  lineAt: (index: TranscriptLineIndex, line: number) => string | undefined,
): VirtualizedLines {
  return {
    get length(): number {
      return currentIndex()?.totalRows ?? 0;
    },
    lineAt: (line) => {
      const index = currentIndex();
      return index === undefined ? undefined : lineAt(index, line);
    },
  };
}

function rowForLine(index: TranscriptLineIndex, line: number): number {
  const rowCount = Math.max(0, index.offsets.length - 1);
  if (rowCount === 0) return 0;
  let low = 0;
  let high = rowCount - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const end = index.offsets[middle + 1] ?? 0;
    if (end <= line) low = middle + 1;
    else high = middle;
  }
  return low;
}

function isStable(state: TranscriptRowState): boolean {
  return state !== "live";
}

/**
 * Status/banner rows (spacers and one-line notices like "now acting as X")
 * are transcript filler, not message content: they must never open as a
 * fullscreen surface.
 */
function isNoticeRow(component: Component): boolean {
  return component instanceof Text || component instanceof Spacer;
}

/**
 * Package transcript seam. Settled rows are never reopened; only the live
 * tail may repaint until its producer reaches a final state.
 */
export class TranscriptComponent extends Container {
  private static readonly MAX_COLUMN_ENTRIES = 3;
  private rows: TranscriptRow[] = [];
  private readonly onOpen: ((request: TranscriptOpenRequest) => void) | undefined;
  private readonly requestRender: () => void;
  private scroll = 0;
  private renderedRawLines: readonly string[] = [];
  private renderedLineRows: number[] = [];
  private readonly renderCache = new TranscriptRenderCache();
  private readonly lineIndexes = new Map<number, TranscriptLineIndex>();
  private readonly preparedLineIndexes = new Map<number, TranscriptLineIndex>();
  private preparedIndexEpoch = 0;
  private volatileStart = -1;
  private renderedLineOffset = 0;
  private renderedColumns = 1;
  private viewportIndex: TranscriptLineIndex | undefined;
  private readonly viewportFrame: ScrollFrame;
  private readonly selectionController: TranscriptSelectionController;
  readonly cancelClaim: CancelClaim = {
    rung: "request",
    isActive: () => this.selectionController.isActive(),
    settle: () => this.selectionController.clear(),
  };

  constructor(
    options: {
      onOpen?: (request: TranscriptOpenRequest) => void;
      copy?: (text: string) => Promise<void>;
      requestRender?: () => void;
    } = {},
  ) {
    super();
    this.onOpen = options.onOpen;
    this.requestRender = options.requestRender ?? ((): void => {});
    this.viewportFrame = new ScrollFrame({
      columns: 1,
      rows: 1,
      id: "transcript-scroll",
      scrollbar: "auto",
      scrollbarTheme: {
        track: (text) => theme.fg("dim", text),
        thumb: (text) => theme.fg("accent", text),
      },
      lines: transcriptViewportLines(
        () => this.viewportIndex,
        (index, line) => this.lineAt(index, line),
      ),
    });
    this.selectionController = new TranscriptSelectionController(
      {
        getRenderedRawLines: () => this.renderedRawLines,
        getRenderedLineRows: () => this.renderedLineRows,
        getRenderedLineOffset: () => this.renderedLineOffset,
        getRenderedColumns: () => this.renderedColumns,
        lineAt: (line) => this.lineAt(this.lineIndexFor(this.renderedColumns), line),
        rowComponent: (row) => this.rows[row]?.component,
        openRow: (row) => {
          this.openRow(row);
        },
        scrollBy: (delta) => this.scrollBy(delta),
        invalidate: () => this.invalidate(),
        requestRender: this.requestRender,
        paintLine: (line, columns) =>
          this.renderCache.paintLine(line, columns, () =>
            theme.surfaceFor("transcript", line, columns),
          ),
      },
      options.copy,
    );
  }

  legend(): readonly string[] {
    return transcriptLegend();
  }

  /** Whether the transcript holds message rows (vs. its empty placeholder).
   *  Lets the viewport layout reserve rows for streamed content on short
   *  terminals without stealing the home surface when idle. */
  hasContent(): boolean {
    return this.rows.length > 0;
  }

  /** Rows scrolled up from the live tail; the viewport layout windows by this. */
  get scrollOffset(): number {
    return this.scroll;
  }

  setScrollOffset(offset: number): void {
    this.scroll = Math.max(0, Math.floor(offset));
  }

  scrollBy(delta: -1 | 1): void {
    const next = Math.max(0, this.scroll + delta);
    if (next !== this.scroll) this.scroll = next;
  }

  snapshot(): readonly TranscriptRow[] {
    return this.rows.map((row) => ({ ...row }));
  }

  openRow(index: number): boolean {
    const row = this.rows[index];
    if (row === undefined || this.onOpen === undefined) return false;
    if (isNoticeRow(row.component)) return false;
    this.onOpen({ index, row });
    return true;
  }

  stablePrefixLength(): number {
    return this.volatileStart === -1 ? this.rows.length : this.volatileStart;
  }

  appendSettled(component: Component, outcome: TranscriptOutcome = "complete"): void {
    this.append(component, "settled", outcome);
  }

  appendLive(component: Component): void {
    this.append(component, "live");
  }

  finalize(component: Component, outcome: TranscriptOutcome = "complete"): void {
    this.transition(component, "final", outcome);
  }

  completeLateResult(component: Component, outcome: TranscriptOutcome = "complete"): void {
    this.transition(component, "late-result", outcome);
  }

  /** Insert a finished entry before the repaintable tail, preserving its prefix boundary. */
  appendLateResult(component: Component, outcome: TranscriptOutcome = "complete"): void {
    const liveIndex = this.rows.findIndex((row) => row.state === "live");
    const index = liveIndex === -1 ? this.rows.length : liveIndex;
    this.rows.splice(index, 0, { component, state: "late-result", outcome });
    this.children.splice(index, 0, component);
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  /** Insert a follow-up directly after the tool row that produced it. */
  appendAfter(
    anchor: Component,
    component: Component,
    outcome: TranscriptOutcome = "complete",
  ): void {
    const anchorIndex = this.rows.findIndex((row) => row.component === anchor);
    if (anchorIndex === -1) {
      this.appendLateResult(component, outcome);
      return;
    }
    const index = anchorIndex + 1;
    this.rows.splice(index, 0, { component, state: "late-result", outcome });
    this.children.splice(index, 0, component);
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  interruptLive(): void {
    for (let index = 0; index < this.rows.length; index += 1) {
      const row = this.rows[index];
      if (row?.state === "live") {
        this.rows[index] = { component: row.component, state: "final", outcome: "interrupted" };
      }
    }
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  override addChild(component: Component): void {
    this.appendSettled(component);
  }

  override removeChild(component: Component): void {
    const index = this.children.indexOf(component);
    if (index === -1) return;
    this.children.splice(index, 1);
    this.rows.splice(index, 1);
    this.renderCache.deleteRow(component);
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  override clear(): void {
    this.rows = [];
    this.scroll = 0;
    this.viewportIndex = undefined;
    this.viewportFrame.scrollToStart();
    this.renderCache.clear();
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
    super.clear();
  }

  override invalidate(): void {
    this.renderCache.clear();
    this.invalidateLineIndexes();
    super.invalidate();
  }

  /** Indexed row count for the application viewport's virtualized render path. */
  getContentRows(width: number): number {
    if (this.rows.length === 0) return 2;
    const columns = columnsFor(width);
    const index = this.lineIndexFor(columns);
    this.preparedLineIndexes.set(columns, index);
    this.expirePreparedLineIndexes();
    return index.totalRows;
  }

  private invalidateLineIndexes(): void {
    this.selectionController.clear();
    this.lineIndexes.clear();
    this.preparedLineIndexes.clear();
    this.preparedIndexEpoch += 1;
  }

  private expirePreparedLineIndexes(): void {
    const epoch = ++this.preparedIndexEpoch;
    queueMicrotask(() => {
      if (this.preparedIndexEpoch === epoch) this.preparedLineIndexes.clear();
    });
  }

  private refreshVolatileStart(): void {
    const firstLive = this.rows.findIndex((row) => !isStable(row.state));
    this.volatileStart = firstLive === -1 ? -1 : firstLive;
  }

  private lineIndexFor(columns: number): TranscriptLineIndex {
    const cached = this.lineIndexes.get(columns);
    if (cached !== undefined) {
      if (this.volatileStart === -1) return cached;
      const refreshed = this.refreshLineIndex(cached, columns);
      this.setLineIndex(columns, refreshed);
      return refreshed;
    }

    const layouts: Array<VirtualizedLines> = [];
    const offsets: number[] = [0];
    for (let rowIndex = 0; rowIndex < this.rows.length; rowIndex += 1) {
      const layout = this.layoutForRow(rowIndex, columns);
      layouts.push(layout);
      offsets.push((offsets[offsets.length - 1] ?? 0) + layout.length);
    }
    const index: TranscriptLineIndex = {
      columns,
      layouts,
      offsets,
      totalRows: offsets[offsets.length - 1] ?? 0,
    };
    this.setLineIndex(columns, index);
    return index;
  }

  private lineIndexForRender(columns: number): TranscriptLineIndex {
    const prepared = this.preparedLineIndexes.get(columns);
    if (prepared !== undefined) {
      this.preparedLineIndexes.delete(columns);
      return prepared;
    }
    return this.lineIndexFor(columns);
  }

  private setLineIndex(columns: number, index: TranscriptLineIndex): void {
    if (
      !this.lineIndexes.has(columns) &&
      this.lineIndexes.size >= TranscriptComponent.MAX_COLUMN_ENTRIES
    ) {
      const oldest = this.lineIndexes.keys().next().value;
      if (oldest !== undefined) this.lineIndexes.delete(oldest);
    }
    this.lineIndexes.set(columns, index);
  }

  private refreshLineIndex(cached: TranscriptLineIndex, columns: number): TranscriptLineIndex {
    const stableEnd = Math.max(0, Math.min(this.volatileStart, this.rows.length));
    const layouts = cached.layouts;
    const offsets = cached.offsets;
    layouts.length = stableEnd;
    offsets.length = stableEnd + 1;
    for (let rowIndex = stableEnd; rowIndex < this.rows.length; rowIndex += 1) {
      const layout = this.layoutForRow(rowIndex, columns);
      layouts.push(layout);
      offsets.push((offsets[offsets.length - 1] ?? 0) + layout.length);
    }
    return {
      columns,
      layouts,
      offsets,
      totalRows: offsets[offsets.length - 1] ?? 0,
    };
  }

  private layoutForRow(rowIndex: number, columns: number): VirtualizedLines {
    const row = this.rows[rowIndex];
    if (row === undefined) return virtualizedLinesFromArray([]);
    const cached = isStable(row.state)
      ? this.renderCache.getRow(row.component, columns)
      : undefined;
    if (cached !== undefined) return cached;
    const virtualized = row.component.getContentLines?.(columns);
    if (virtualized !== undefined) {
      if (isStable(row.state)) this.renderCache.setRow(row.component, columns, virtualized);
      return virtualized;
    }
    const rendered = clampLines(row.component.render(columns), columns);
    if (isStable(row.state)) this.renderCache.setRow(row.component, columns, rendered);
    return virtualizedLinesFromArray(rendered);
  }

  private lineAt(index: TranscriptLineIndex, line: number): string | undefined {
    if (line < 0 || line >= index.totalRows) return undefined;
    const rowIndex = rowForLine(index, line);
    const rowStart = index.offsets[rowIndex] ?? 0;
    return index.layouts[rowIndex]?.lineAt(line - rowStart);
  }

  private materializeWindow(
    index: TranscriptLineIndex,
    start: number,
    count: number,
    context?: RenderContext,
    regionWidth = index.columns,
  ): TranscriptRenderWindow {
    const startRow = Math.max(0, Math.min(Math.floor(start), index.totalRows));
    const endRow = Math.max(
      startRow,
      Math.min(index.totalRows, startRow + Math.max(0, Math.floor(count))),
    );
    const lines: string[] = [];
    const lineRows: number[] = [];
    if (startRow < endRow && index.layouts.length > 0) {
      let rowIndex = rowForLine(index, startRow);
      while (rowIndex < index.layouts.length) {
        const rowStart = index.offsets[rowIndex] ?? 0;
        const rowEnd = index.offsets[rowIndex + 1] ?? rowStart;
        if (rowStart >= endRow) break;
        const layout = index.layouts[rowIndex];
        if (layout === undefined) {
          rowIndex += 1;
          continue;
        }
        const first = Math.max(startRow, rowStart) - rowStart;
        const last = Math.min(endRow, rowEnd) - rowStart;
        for (let lineIndex = first; lineIndex < last; lineIndex += 1) {
          const line = layout.lineAt(lineIndex);
          if (line === undefined) continue;
          lines.push(line);
          lineRows.push(rowIndex);
        }
        rowIndex += 1;
      }
    }

    this.renderedRawLines = lines;
    this.renderedLineRows = lineRows;
    this.renderedLineOffset = startRow;
    this.renderedColumns = index.columns;
    if (lines.length > 0) {
      context?.publish({
        id: "transcript-select-surface",
        column: 0,
        row: 0,
        width: regionWidth,
        height: lines.length,
        clickOnly: true,
        supportsDrag: true,
        textSelectionSurface: true,
        handlePointer: (intent) => this.selectionController.handleSurfacePointer(intent),
      });
      if (context !== undefined) {
        const firstVisibleRow = rowForLine(index, startRow);
        for (let rowIndex = firstVisibleRow; rowIndex < index.layouts.length; rowIndex += 1) {
          const row = this.rows[rowIndex];
          if (row === undefined || !isTranscriptExpandable(row.component)) continue;
          const rowStart = index.offsets[rowIndex] ?? 0;
          const rowEnd = index.offsets[rowIndex + 1] ?? rowStart;
          const clippedStart = Math.max(startRow, rowStart);
          const clippedEnd = Math.min(endRow, rowEnd);
          if (clippedEnd <= clippedStart) {
            if (rowStart >= endRow) break;
            continue;
          }
          context.publish({
            id: `transcript-expand-${rowIndex}`,
            column: 0,
            row: clippedStart - startRow,
            width: regionWidth,
            height: clippedEnd - clippedStart,
            clickOnly: true,
            supportsDrag: true,
            handlePointer: (intent) =>
              this.selectionController.handleExpandablePointer(
                row.component as Component & TranscriptExpandable,
                clippedStart,
                intent,
              ),
          });
        }
      }
    }
    return { startRow, lines, lineRows };
  }

  override render(width: number, context?: RenderContext): string[] {
    const columns = columnsFor(width);
    this.selectionController.clearIfColumnsChanged(columns);
    if (this.rows.length === 0) {
      return this.paint(
        clampLines(
          [theme.fg("dim", EMPTY_TRANSCRIPT), theme.fg("dim", transcriptLegend().join(" · "))],
          columns,
        ),
        columns,
      );
    }
    return this.paint(this.renderRows(columns, context), columns);
  }

  /** Render only the visible transcript window; a scrollbar reserves one column on overflow. */
  renderViewport(width: number, rows: number, _context?: RenderContext): string[] {
    const columns = columnsFor(width);
    const budget = rowsFor(rows);
    const context = _context;
    if (this.rows.length === 0) {
      const empty = clampLines(
        [theme.fg("dim", EMPTY_TRANSCRIPT), theme.fg("dim", transcriptLegend().join(" · "))],
        columns,
      );
      this.scroll = 0;
      this.viewportIndex = undefined;
      this.viewportFrame.setViewport(columns, budget);
      this.viewportFrame.scrollToStart();
      this.renderedRawLines = empty;
      this.renderedLineRows = [];
      this.renderedLineOffset = 0;
      this.renderedColumns = columns;
      return this.paint(empty, columns);
    }

    const contentColumns = Math.max(1, columns - 1);
    const contentIndex = this.lineIndexForRender(contentColumns);
    let index = contentIndex;
    if (contentIndex.totalRows <= budget) {
      const fullIndex = this.lineIndexForRender(columns);
      if (fullIndex.totalRows <= budget) {
        this.selectionController.clearIfColumnsChanged(fullIndex.columns);
        this.scroll = 0;
        this.viewportIndex = fullIndex;
        this.viewportFrame.setViewport(columns, budget);
        this.viewportFrame.scrollToStart();
        const window = this.materializeWindow(fullIndex, 0, budget, context);
        const lines = this.viewportFrame
          .renderViewport(columns, budget, this.viewportContext(context, 0))
          .slice(0, window.lines.length);
        return this.paint(clampLines(lines, columns), columns, window.startRow);
      }
      index = fullIndex;
    }
    this.selectionController.clearIfColumnsChanged(index.columns);

    this.viewportIndex = index;
    this.viewportFrame.setViewport(columns, budget);
    const maxScrollOffset = this.viewportFrame.maxScrollOffset;
    const tailOffset = Math.max(0, Math.min(Math.floor(this.scroll), maxScrollOffset));
    const topOffset = maxScrollOffset - tailOffset;
    this.viewportFrame.setScrollOffset(topOffset);
    const window = this.materializeWindow(
      index,
      this.viewportFrame.scrollOffset,
      budget,
      context,
      index.columns,
    );
    const lines = this.viewportFrame.renderViewport(
      columns,
      budget,
      this.viewportContext(context, maxScrollOffset),
    );
    this.scroll = maxScrollOffset - this.viewportFrame.scrollOffset;
    return this.paint(clampLines(lines, columns), columns, window.startRow, index.columns);
  }

  private viewportContext(
    context: RenderContext | undefined,
    maxScrollOffset: number,
  ): RenderContext | undefined {
    if (context === undefined) return undefined;
    const wrap = (current: RenderContext): RenderContext => ({
      publish: (region): void => {
        current.publish({
          ...region,
          handlePointer: (intent): void => {
            region.handlePointer(intent);
            this.scroll = Math.max(0, maxScrollOffset - this.viewportFrame.scrollOffset);
          },
        });
      },
      offset: (rows, columns = 0): RenderContext => wrap(current.offset(rows, columns)),
      ...(current.setBounds === undefined
        ? {}
        : {
            setBounds: (bounds, anchor): void => current.setBounds?.(bounds, anchor),
          }),
    });
    return wrap(context);
  }

  private append(
    component: Component,
    state: TranscriptRowState,
    outcome?: TranscriptOutcome,
  ): void {
    this.rows.push({ component, state, ...(outcome === undefined ? {} : { outcome }) });
    this.children.push(component);
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  private transition(
    component: Component,
    state: TranscriptRowState,
    outcome: TranscriptOutcome,
  ): void {
    const index = this.rows.findIndex((row) => row.component === component);
    if (index === -1) return;
    this.renderCache.deleteRow(component);
    this.rows[index] = { component, state, outcome };
    this.invalidateLineIndexes();
    this.refreshVolatileStart();
  }

  private renderRows(columns: number, context?: RenderContext): string[] {
    const lines = renderTranscriptRows({
      rows: this.rows,
      columns,
      context,
      renderCache: this.renderCache,
      onSurfacePointer: (intent) => this.selectionController.handleSurfacePointer(intent),
      onExpandablePointer: (component, lineStart, intent) =>
        this.selectionController.handleExpandablePointer(component, lineStart, intent),
      setRendered: (rendered, lineRows) => {
        this.renderedRawLines = rendered;
        this.renderedLineRows = lineRows;
        this.renderedLineOffset = 0;
        this.renderedColumns = columns;
      },
    });
    return lines;
  }

  private paint(
    lines: readonly string[],
    columns: number,
    lineOffset = 0,
    selectableColumns = columns,
  ): string[] {
    return this.selectionController.paint(lines, columns, lineOffset, selectableColumns);
  }
}
