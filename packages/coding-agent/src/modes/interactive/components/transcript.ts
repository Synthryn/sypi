import {
  Container,
  ScrollView,
  Spacer,
  Text,
  type CancelClaim,
  type Component,
  type PointerIntent,
  type RenderContext,
  type VirtualizedLines,
  virtualizedLinesFromArray,
  visibleWidth,
  clampLines,
  truncateToWidth,
  getKeybindings,
  getGraphemeSegmenter,
} from "@synthryn/sypi-tui";

import { theme } from "../theme/theme.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { copyToClipboard } from "../../../utils/clipboard.ts";
import { formatKeyText } from "./keybinding-hints.ts";
import {
  type TranscriptLineIndex,
  type TranscriptRenderWindow,
  TranscriptRenderCache,
} from "./transcript-render-cache.ts";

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

/** Movement (Manhattan cells) before a press becomes a drag-to-select. */
const SELECT_DRAG_THRESHOLD = 1;

// ESC-led patterns built from the ESC code point so no control character
// appears literally in a regex (no-control-regex).
const ESC = "\x1b";
const ANSI_OR_OSC = new RegExp(
  `^(?:${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^\\x07${ESC}]*(?:\\x07|${ESC}\\\\)|${ESC}_[^\\x07${ESC}]*(?:\\x07|${ESC}\\\\))`,
);
const graphemeSegmenter = getGraphemeSegmenter();

interface TranscriptSelection {
  readonly anchorLine: number;
  readonly anchorCol: number;
  readonly activeLine: number;
  readonly activeCol: number;
}

function columnsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

function rowsFor(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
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

interface TranscriptExpandable {
  toggleTranscriptExpansion(): void;
}

function isTranscriptExpandable(
  component: Component,
): component is Component & TranscriptExpandable {
  return (
    typeof component === "object" &&
    component !== null &&
    "toggleTranscriptExpansion" in component &&
    typeof component.toggleTranscriptExpansion === "function"
  );
}

/** Slice plain text by terminal cells, keeping whole grapheme clusters. */
function sliceColumns(text: string, startCol: number, endCol: number): string {
  const start = Math.max(0, startCol);
  const end = Math.max(start, endCol);
  if (end <= start) return "";
  let result = "";
  let column = 0;
  for (const { segment } of graphemeSegmenter.segment(text)) {
    const width = visibleWidth(segment);
    if (column < end && column + width > start) result += segment;
    column += width;
    if (column >= end) break;
  }
  return result;
}

/** Raw string offset where the visible column `targetCol` begins. */
function columnBoundary(line: string, targetCol: number): number {
  if (targetCol <= 0) return 0;
  let column = 0;
  let index = 0;
  while (index < line.length) {
    const ansi = ANSI_OR_OSC.exec(line.slice(index));
    if (ansi !== null) {
      index += ansi[0].length;
      continue;
    }
    let textEnd = index;
    while (textEnd < line.length && ANSI_OR_OSC.exec(line.slice(textEnd)) === null) {
      textEnd += 1;
    }
    const text = line.slice(index, textEnd);
    let consumed = 0;
    for (const { segment, index: segmentIndex } of graphemeSegmenter.segment(text)) {
      const width = visibleWidth(segment);
      if (column + width > targetCol) return index + segmentIndex;
      column += width;
      consumed = segmentIndex + segment.length;
      if (column >= targetCol) return index + consumed;
    }
    index = textEnd;
  }
  return index;
}

/** Paint a selected span as a stable surface, even when its content resets SGR state. */
function applySelectionSpan(line: string, startCol: number, endCol: number): string {
  const openAt = columnBoundary(line, startCol);
  const closeAt = columnBoundary(line, endCol);
  if (closeAt <= openAt) return line;
  const selected = line.slice(openAt, closeAt);
  const selectedWidth = visibleWidth(selected);
  if (selectedWidth <= 0) return line;
  const selectedSurface =
    theme.getBgAnsi("selectedBg") === ""
      ? `\x1b[7m${selected}\x1b[27m`
      : theme.surfaceFor("selection", selected, selectedWidth);
  return `${line.slice(0, openAt)}${selectedSurface}${line.slice(closeAt)}`;
}

/** Apply the selection's column span for one content line. */
function applySelectionToLine(
  line: string,
  selection: TranscriptSelection,
  lineIndex: number,
  selectableColumns = visibleWidth(line),
): string {
  const topLine = Math.min(selection.anchorLine, selection.activeLine);
  const bottomLine = Math.max(selection.anchorLine, selection.activeLine);
  if (lineIndex < topLine || lineIndex > bottomLine) return line;
  const anchorIsTop = selection.anchorLine <= selection.activeLine;
  let start: number;
  let end: number;
  if (topLine === bottomLine) {
    start = Math.min(selection.anchorCol, selection.activeCol);
    end = Math.min(Math.max(selection.anchorCol, selection.activeCol), selectableColumns);
  } else if (lineIndex === topLine) {
    start = anchorIsTop ? selection.anchorCol : selection.activeCol;
    end = selectableColumns;
  } else if (lineIndex === bottomLine) {
    start = 0;
    end = Math.min(anchorIsTop ? selection.activeCol : selection.anchorCol, selectableColumns);
  } else {
    start = 0;
    end = selectableColumns;
  }
  return applySelectionSpan(line, start, end);
}

/**
 * Package transcript seam. Settled rows are never reopened; only the live
 * tail may repaint until its producer reaches a final state.
 */
export class TranscriptComponent extends Container {
  private static readonly MAX_COLUMN_ENTRIES = 3;
  private rows: TranscriptRow[] = [];
  private readonly onOpen: ((request: TranscriptOpenRequest) => void) | undefined;
  private readonly copy: (text: string) => Promise<void>;
  /** Schedules a frame for state that settles outside an input turn. */
  private readonly requestRender: () => void;
  /** Rows scrolled up from the live tail; 0 follows the newest content. */
  private scroll = 0;
  /** ANSI-styled lines of the last rendered window, indexed by local line. */
  private renderedRawLines: readonly string[] = [];
  /** Transcript row index owning each rendered window line. */
  private renderedLineRows: number[] = [];
  /** Per-frame memo of ANSI-stripped line text. Stripping every line eagerly
   *  cost O(session lines) per render — twice per frame via ViewportLayout's
   *  measure and publish passes — so plain text is derived only for the lines
   *  a selection actually touches. */
  private plainLineCache: Array<string | undefined> = [];
  private readonly renderCache = new TranscriptRenderCache();
  /** Prefix-sum indexes let the application viewport materialize only its window. */
  private readonly lineIndexes = new Map<number, TranscriptLineIndex>();
  /** Measurements reused only by the synchronous viewport pass that requested them. */
  private readonly preparedLineIndexes = new Map<number, TranscriptLineIndex>();
  private preparedIndexEpoch = 0;
  /** First repaintable row; settled prefixes remain indexed across live frames. */
  private volatileStart = -1;
  /** Global content line represented by renderedRawLines[0]. */
  private renderedLineOffset = 0;
  private renderedColumns = 1;
  private selection: TranscriptSelection | null = null;
  private pressAnchor: { readonly line: number; readonly col: number } | null = null;
  private pressCopyMode = false;
  private pressDismissesSelection = false;
  private selectionStarted = false;
  private copyState: "idle" | "copied" | "failed" = "idle";
  /** Esc clears an active selection before any focused layer claim settles. */
  readonly cancelClaim: CancelClaim = {
    rung: "request",
    isActive: () => this.selection !== null,
    settle: () => this.clearSelection(),
  };

  constructor(
    options: {
      onOpen?: (request: TranscriptOpenRequest) => void;
      /** Copy seam for tests; defaults to the system clipboard. */
      copy?: (text: string) => Promise<void>;
      requestRender?: () => void;
    } = {},
  ) {
    super();
    this.onOpen = options.onOpen;
    this.copy = options.copy ?? copyToClipboard;
    this.requestRender = options.requestRender ?? ((): void => {});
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

  /** Reconcile the scroll offset after the viewport clamps it to its window. */
  setScrollOffset(offset: number): void {
    this.scroll = Math.max(0, Math.floor(offset));
  }

  /** One wheel notch: positive reveals older lines, negative returns to the tail. */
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
    this.clearSelection();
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
    this.plainLineCache = [];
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
        handlePointer: (intent) => this.handleSurfacePointer(intent),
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
              this.handleExpandablePointer(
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
    if (this.selection !== null && this.renderedColumns !== columns) this.clearSelection();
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
      this.renderedRawLines = empty;
      this.renderedLineRows = [];
      this.renderedLineOffset = 0;
      this.renderedColumns = columns;
      this.plainLineCache = [];
      return this.paint(empty, columns);
    }

    const contentColumns = Math.max(1, columns - 1);
    const contentIndex = this.lineIndexForRender(contentColumns);
    let index = contentIndex;
    if (contentIndex.totalRows <= budget) {
      const fullIndex = this.lineIndexForRender(columns);
      if (fullIndex.totalRows <= budget) {
        if (this.selection !== null && this.renderedColumns !== fullIndex.columns) {
          this.clearSelection();
        }
        this.scroll = 0;
        const window = this.materializeWindow(fullIndex, 0, budget, context);
        return this.paint(window.lines, columns, window.startRow);
      }
      index = fullIndex;
    }
    if (this.selection !== null && this.renderedColumns !== index.columns) this.clearSelection();

    const maxScrollOffset = Math.max(0, index.totalRows - budget);
    const tailOffset = Math.max(0, Math.min(Math.floor(this.scroll), maxScrollOffset));
    const topOffset = maxScrollOffset - tailOffset;
    const window = this.materializeWindow(index, topOffset, budget, context, index.columns);
    const source: VirtualizedLines = {
      length: index.totalRows,
      lineAt: (line) => this.lineAt(index, line),
    };
    const scrollView = new ScrollView(source, {
      height: budget,
      scrollbar: "always",
      theme: {
        track: (text) => theme.fg("dim", text),
        thumb: (text) => theme.fg("accent", text),
      },
    });
    scrollView.setScrollOffset(topOffset);
    const lines = scrollView.render(columns);
    this.scroll = maxScrollOffset - scrollView.scrollOffset;
    return this.paint(clampLines(lines, columns), columns, window.startRow, index.columns);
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
    if (this.rows.length === 0) {
      return clampLines(
        [theme.fg("dim", EMPTY_TRANSCRIPT), theme.fg("dim", transcriptLegend().join(" · "))],
        columns,
      );
    }
    const lines: string[] = [];
    const lineRows: number[] = [];
    const expandableRows: Array<{
      readonly component: Component & TranscriptExpandable;
      readonly lineStart: number;
      readonly lineCount: number;
    }> = [];
    for (const [index, row] of this.rows.entries()) {
      const lineStart = lines.length;
      const childContext = context?.offset(lines.length);
      const stable = isStable(row.state);
      const rowCache = stable ? this.renderCache.getRow(row.component, columns) : undefined;
      const rendered =
        rowCache === undefined
          ? clampLines(row.component.render(columns, childContext), columns)
          : Array.from(
              { length: rowCache.length },
              (_, lineIndex) => rowCache.lineAt(lineIndex) ?? "",
            );
      if (context === undefined && stable && rowCache === undefined) {
        this.renderCache.setRow(row.component, columns, rendered);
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
      // One drag-to-select surface over the whole content. The viewport
      // clips it to the visible window and hands back content coordinates,
      // so clicks, wheel, and drags all land here regardless of scroll.
      context?.publish({
        id: "transcript-select-surface",
        column: 0,
        row: 0,
        width: columns,
        height: lines.length,
        clickOnly: true,
        supportsDrag: true,
        textSelectionSurface: true,
        handlePointer: (intent) => this.handleSurfacePointer(intent),
      });
      for (const [regionIndex, row] of expandableRows.entries()) {
        context?.publish({
          id: `transcript-expand-${regionIndex}`,
          column: 0,
          row: row.lineStart,
          width: columns,
          height: row.lineCount,
          clickOnly: true,
          supportsDrag: true,
          handlePointer: (intent) =>
            this.handleExpandablePointer(row.component, row.lineStart, intent),
        });
      }
    }
    this.renderedRawLines = lines;
    this.renderedLineRows = lineRows;
    this.renderedLineOffset = 0;
    this.renderedColumns = columns;
    this.plainLineCache = [];
    return lines;
  }

  /** Plain text of one rendered line, derived on demand and memoized per frame. */
  private plainLineAt(index: number): string | undefined {
    const localIndex = index - this.renderedLineOffset;
    const raw =
      this.renderedRawLines[localIndex] ??
      this.lineAt(this.lineIndexFor(this.renderedColumns), index);
    if (raw === undefined) return undefined;
    const cached = this.plainLineCache[localIndex];
    if (cached !== undefined) return cached;
    // Image payloads (kitty APC) are not selectable text.
    const text = raw.includes("\x1b_") ? "" : stripAnsi(raw);
    if (localIndex >= 0 && localIndex < this.plainLineCache.length + 1) {
      this.plainLineCache[localIndex] = text;
    }
    return text;
  }

  private paint(
    lines: readonly string[],
    columns: number,
    lineOffset = 0,
    selectableColumns = columns,
  ): string[] {
    const selection = this.selection;
    const bottomLine =
      selection === null ? -1 : Math.max(selection.anchorLine, selection.activeLine);

    return lines.map((line, index) => {
      const contentLine = index + lineOffset;
      let painted = line;
      if (selection !== null) {
        painted = applySelectionToLine(line, selection, contentLine, selectableColumns);
        if (contentLine === bottomLine && this.copyState !== "idle") {
          // Reserve room for the copy tag so it never clips.
          const tag = this.copyState === "copied" ? " · copied" : " · copy failed";
          const reserved = Math.max(1, columns - visibleWidth(tag));
          painted = truncateToWidth(painted, reserved, "") + theme.fg("dim", tag);
        }
      } else {
        return this.renderCache.paintLine(line, columns, () =>
          theme.surfaceFor("transcript", painted, columns),
        );
      }
      return theme.surfaceFor("transcript", painted, columns);
    });
  }

  private handleSurfacePointer(intent: PointerIntent): void {
    switch (intent.kind) {
      case "scroll":
        // Pointer wheel deltas follow screen direction; transcript offsets grow
        // away from the live tail toward older content.
        this.scrollBy(intent.delta === -1 ? 1 : -1);
        break;
      case "activate":
        this.beginPress(
          intent.row + this.renderedLineOffset,
          intent.column,
          intent.copyMode === true,
        );
        break;
      case "drag":
        if (intent.phase === "move") {
          this.extendSelection(intent.row + this.renderedLineOffset, intent.column);
        } else {
          this.finishDrag(intent.row + this.renderedLineOffset, intent.column);
        }
        break;
      case "dismiss":
        this.clearSelection();
        break;
      case "hover":
        break;
    }
  }

  private handleExpandablePointer(
    component: Component & TranscriptExpandable,
    lineStart: number,
    intent: PointerIntent,
  ): void {
    switch (intent.kind) {
      case "activate":
        this.beginPress(lineStart + intent.row, intent.column, intent.copyMode === true);
        return;
      case "drag": {
        const line = lineStart + intent.row;
        if (intent.phase === "move") {
          this.extendSelection(line, intent.column);
          return;
        }
        this.finishExpandablePress(component, line, intent.column);
        return;
      }
      case "dismiss":
        this.clearSelection();
        return;
      case "hover":
      case "scroll":
        return;
    }
  }

  private finishExpandablePress(
    component: Component & TranscriptExpandable,
    line: number,
    col: number,
  ): void {
    const anchor = this.pressAnchor;
    this.pressAnchor = null;
    const copyMode = this.pressCopyMode;
    this.pressCopyMode = false;
    const suppressToggle = this.pressDismissesSelection;
    this.pressDismissesSelection = false;
    if (this.selection !== null && this.selectionStarted) {
      this.selection = { ...this.selection, activeLine: line, activeCol: col };
      this.copySelection();
      return;
    }
    this.selection = null;
    if (anchor !== null && !suppressToggle && !copyMode) {
      this.invalidate();
      component.toggleTranscriptExpansion();
      this.requestRender();
    }
  }

  private beginPress(line: number, col: number, copyMode = false): void {
    this.pressAnchor = { line, col };
    this.pressCopyMode = copyMode;
    this.selectionStarted = false;
    // A new press dismisses an earlier selection; its release must not
    // then open a row underneath it.
    this.pressDismissesSelection = this.selection !== null;
    if (this.selection !== null) {
      this.selection = null;
      this.copyState = "idle";
    }
  }

  private extendSelection(line: number, col: number): void {
    const anchor = this.pressAnchor;
    if (anchor === null) return;
    if (!this.selectionStarted) {
      const distance = Math.abs(line - anchor.line) + Math.abs(col - anchor.col);
      if (distance < SELECT_DRAG_THRESHOLD) return;
      this.selectionStarted = true;
    }
    this.selection = {
      anchorLine: anchor.line,
      anchorCol: anchor.col,
      activeLine: line,
      activeCol: col,
    };
  }

  private finishDrag(line: number, col: number): void {
    const anchor = this.pressAnchor;
    this.pressAnchor = null;
    const copyMode = this.pressCopyMode;
    this.pressCopyMode = false;
    const suppressOpen = this.pressDismissesSelection;
    this.pressDismissesSelection = false;
    if (this.selection !== null && this.selectionStarted) {
      this.selection = { ...this.selection, activeLine: line, activeCol: col };
      this.copySelection();
      return;
    }
    this.selection = null;
    if (anchor !== null && !suppressOpen && !copyMode) {
      this.openRowAtLine(anchor.line);
    }
  }

  private clearSelection(): void {
    this.selection = null;
    this.pressAnchor = null;
    this.pressCopyMode = false;
    this.selectionStarted = false;
    this.copyState = "idle";
  }

  private openRowAtLine(line: number): void {
    const localLine = line - this.renderedLineOffset;
    const index = Math.max(
      0,
      Math.min(Math.floor(localLine), Math.max(0, this.renderedLineRows.length - 1)),
    );
    const row = this.renderedLineRows[index];
    if (row === undefined) return;
    const component = this.rows[row]?.component;
    if (component !== undefined && isTranscriptExpandable(component)) {
      this.invalidate();
      component.toggleTranscriptExpansion();
      this.requestRender();
      return;
    }
    this.openRow(row);
  }

  private copySelection(): void {
    const selection = this.selection;
    if (selection === null) return;
    const text = this.selectedText(selection);
    if (text.length === 0) return;
    // The pointer frame is already drawn by the time the clipboard settles, so
    // the outcome only reaches the user if it asks for a frame of its own. A
    // selection replaced while the write was in flight owns the tag by then, so
    // a late result must not stamp its verdict onto it.
    const settle = (state: "copied" | "failed"): void => {
      if (this.selection !== selection) return;
      this.copyState = state;
      this.requestRender();
    };
    void this.copy(text).then(
      () => settle("copied"),
      () => settle("failed"),
    );
  }

  private selectedText(selection: TranscriptSelection): string {
    const topLine = Math.min(selection.anchorLine, selection.activeLine);
    const bottomLine = Math.max(selection.anchorLine, selection.activeLine);
    const anchorIsTop = selection.anchorLine <= selection.activeLine;
    const topCol = anchorIsTop ? selection.anchorCol : selection.activeCol;
    const bottomCol = anchorIsTop ? selection.activeCol : selection.anchorCol;
    const parts: string[] = [];
    for (let lineIndex = topLine; lineIndex <= bottomLine; lineIndex += 1) {
      const text = this.plainLineAt(lineIndex);
      if (text === undefined) continue;
      let start = 0;
      let end = text.length;
      if (lineIndex === topLine && lineIndex === bottomLine) {
        start = Math.min(topCol, bottomCol);
        end = Math.max(topCol, bottomCol);
      } else if (lineIndex === topLine) {
        start = topCol;
      } else if (lineIndex === bottomLine) {
        end = bottomCol;
      }
      parts.push(sliceColumns(text, start, end).trimEnd());
    }
    return parts.join("\n");
  }
}
