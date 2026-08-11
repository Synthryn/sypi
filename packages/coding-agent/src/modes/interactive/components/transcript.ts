import {
  Container,
  ScrollView,
  Spacer,
  Text,
  type CancelClaim,
  type Component,
  type PointerIntent,
  type RenderContext,
  visibleWidth,
  clampLines,
  truncateToWidth,
  getKeybindings,
} from "@synthryn/sypi-tui";

import { theme } from "../theme/theme.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { copyToClipboard } from "../../../utils/clipboard.ts";
import { formatKeyText } from "./keybinding-hints.ts";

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
const SELECT_DRAG_THRESHOLD = 3;

// ESC-led patterns built from the ESC code point so no control character
// appears literally in a regex (no-control-regex).
const ESC = "\x1b";
const ANSI_OR_OSC = new RegExp(
  `^(?:${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^\\x07${ESC}]*(?:\\x07|${ESC}\\\\))`,
);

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

/** Slice plain text by visible columns, keeping whole code points. */
function sliceColumns(text: string, startCol: number, endCol: number): string {
  const start = Math.max(0, startCol);
  const end = Math.max(start, endCol);
  if (end <= start) return "";
  let result = "";
  let column = 0;
  for (const character of text) {
    const width = visibleWidth(character);
    if (column >= start && column < end) result += character;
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
    const codePoint = line.codePointAt(index);
    if (codePoint === undefined) break;
    const character = String.fromCodePoint(codePoint);
    const width = visibleWidth(character);
    if (column + width > targetCol) break;
    column += width;
    index += character.length;
    if (column >= targetCol) break;
  }
  return index;
}

/** Wrap the visible [startCol, endCol) span of an ANSI-styled line in inverse. */
function applySelectionSpan(line: string, startCol: number, endCol: number): string {
  const openAt = columnBoundary(line, startCol);
  const closeAt = columnBoundary(line, endCol);
  if (closeAt <= openAt) return line;
  return `${line.slice(0, openAt)}\x1b[7m${line.slice(openAt, closeAt)}\x1b[27m${line.slice(closeAt)}`;
}

/** Apply the selection's column span for one content line. */
function applySelectionToLine(
  line: string,
  selection: TranscriptSelection,
  lineIndex: number,
): string {
  const topLine = Math.min(selection.anchorLine, selection.activeLine);
  const bottomLine = Math.max(selection.anchorLine, selection.activeLine);
  if (lineIndex < topLine || lineIndex > bottomLine) return line;
  const anchorIsTop = selection.anchorLine <= selection.activeLine;
  let start: number;
  let end: number;
  if (topLine === bottomLine) {
    start = Math.min(selection.anchorCol, selection.activeCol);
    end = Math.max(selection.anchorCol, selection.activeCol);
  } else if (lineIndex === topLine) {
    start = anchorIsTop ? selection.anchorCol : selection.activeCol;
    end = Number.MAX_SAFE_INTEGER;
  } else if (lineIndex === bottomLine) {
    start = 0;
    end = anchorIsTop ? selection.activeCol : selection.anchorCol;
  } else {
    start = 0;
    end = Number.MAX_SAFE_INTEGER;
  }
  return applySelectionSpan(line, start, end);
}

/**
 * Package transcript seam. Settled rows are never reopened; only the live
 * tail may repaint until its producer reaches a final state.
 */
export class TranscriptComponent extends Container {
  private rows: TranscriptRow[] = [];
  private readonly onOpen: ((request: TranscriptOpenRequest) => void) | undefined;
  private readonly copy: (text: string) => Promise<void>;
  /** Schedules a frame for state that settles outside an input turn. */
  private readonly requestRender: () => void;
  /** Rows scrolled up from the live tail; 0 follows the newest content. */
  private scroll = 0;
  /** ANSI-styled lines of the last rendered content, indexed by content line. */
  private renderedRawLines: readonly string[] = [];
  /** Transcript row index owning each rendered content line. */
  private renderedLineRows: number[] = [];
  /** Per-frame memo of ANSI-stripped line text. Stripping every line eagerly
   *  cost O(session lines) per render — twice per frame via ViewportLayout's
   *  measure and publish passes — so plain text is derived only for the lines
   *  a selection actually touches. */
  private plainLineCache: Array<string | undefined> = [];
  private selection: TranscriptSelection | null = null;
  private pressAnchor: { readonly line: number; readonly col: number } | null = null;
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
    const firstLive = this.rows.findIndex((row) => !isStable(row.state));
    return firstLive === -1 ? this.rows.length : firstLive;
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
  }

  interruptLive(): void {
    for (let index = 0; index < this.rows.length; index += 1) {
      const row = this.rows[index];
      if (row?.state === "live") {
        this.rows[index] = { component: row.component, state: "final", outcome: "interrupted" };
      }
    }
  }

  override addChild(component: Component): void {
    this.appendSettled(component);
  }

  override removeChild(component: Component): void {
    const index = this.children.indexOf(component);
    if (index === -1) return;
    this.children.splice(index, 1);
    this.rows.splice(index, 1);
  }

  override clear(): void {
    this.rows = [];
    this.scroll = 0;
    super.clear();
  }

  override render(width: number, context?: RenderContext): string[] {
    const columns = columnsFor(width);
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

  /**
   * Narrow transcript viewport for deterministic artifact proof. A scrollbar
   * reserves columns only after content has overflowed its row budget.
   * Conforms to the tui Component renderViewport contract.
   */
  renderViewport(width: number, rows: number, _context?: RenderContext): string[] {
    const columns = columnsFor(width);
    const budget = rowsFor(rows);
    const full = this.paint(this.renderRows(columns), columns);
    if (full.length <= budget) {
      this.scroll = 0;
      return full;
    }
    const contentColumns = Math.max(1, columns - 1);
    const reflowed = this.renderRows(contentColumns);
    const padded = reflowed.map(
      (line) => `${line}${" ".repeat(Math.max(0, contentColumns - visibleWidth(line)))}`,
    );
    const scrollView = new ScrollView(padded, {
      height: budget,
      scrollbar: "always",
      theme: {
        track: (text) => theme.fg("dim", text),
        thumb: (text) => theme.fg("accent", text),
      },
    });
    // Transcript offsets are measured from the live tail, while ScrollView
    // offsets are measured from the oldest row. Convert at this seam so zero
    // always follows the newest content.
    const maxScrollOffset = scrollView.maxScrollOffset;
    scrollView.setScrollOffset(maxScrollOffset - this.scroll);
    const lines = scrollView.render(columns);
    this.scroll = maxScrollOffset - scrollView.scrollOffset;
    return this.paint(clampLines(lines, columns), columns);
  }

  private append(
    component: Component,
    state: TranscriptRowState,
    outcome?: TranscriptOutcome,
  ): void {
    this.rows.push({ component, state, ...(outcome === undefined ? {} : { outcome }) });
    this.children.push(component);
  }

  private transition(
    component: Component,
    state: TranscriptRowState,
    outcome: TranscriptOutcome,
  ): void {
    const index = this.rows.findIndex((row) => row.component === component);
    if (index === -1) return;
    this.rows[index] = { component, state, outcome };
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
      const rendered = clampLines(row.component.render(columns, childContext), columns);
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
        handlePointer: (intent) => this.handleSurfacePointer(intent),
      });
      for (const [expandableIndex, row] of expandableRows.entries()) {
        context?.publish({
          id: `transcript-expand-${expandableIndex}`,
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
    this.plainLineCache = [];
    return lines;
  }

  /** Plain text of one rendered line, derived on demand and memoized per frame. */
  private plainLineAt(index: number): string | undefined {
    const raw = this.renderedRawLines[index];
    if (raw === undefined) return undefined;
    const cached = this.plainLineCache[index];
    if (cached !== undefined) return cached;
    // Image payloads (kitty APC) are not selectable text.
    const text = raw.includes("\x1b_") ? "" : stripAnsi(raw);
    this.plainLineCache[index] = text;
    return text;
  }

  private paint(lines: readonly string[], columns: number): string[] {
    const selection = this.selection;
    const bottomLine =
      selection === null ? -1 : Math.max(selection.anchorLine, selection.activeLine);
    return lines.map((line, index) => {
      let painted = line;
      if (selection !== null) {
        painted = applySelectionToLine(line, selection, index);
        if (index === bottomLine && this.copyState !== "idle") {
          // Reserve room for the copy tag so it never clips.
          const tag = this.copyState === "copied" ? " · copied" : " · copy failed";
          const reserved = Math.max(1, columns - visibleWidth(tag));
          painted = truncateToWidth(painted, reserved, "") + theme.fg("dim", tag);
        }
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
        this.beginPress(intent.row, intent.column);
        break;
      case "drag":
        if (intent.phase === "move") this.extendSelection(intent.row, intent.column);
        else this.finishDrag(intent.row, intent.column);
        break;
      case "dismiss":
        this.clearSelection();
        break;
      case "hover":
        break;
    }
  }

  private handleExpandablePointer(
    component: TranscriptExpandable,
    lineStart: number,
    intent: PointerIntent,
  ): void {
    switch (intent.kind) {
      case "activate":
        this.beginPress(lineStart + intent.row, intent.column);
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

  private finishExpandablePress(component: TranscriptExpandable, line: number, col: number): void {
    const anchor = this.pressAnchor;
    this.pressAnchor = null;
    const suppressToggle = this.pressDismissesSelection;
    this.pressDismissesSelection = false;
    if (this.selection !== null && this.selectionStarted) {
      this.selection = { ...this.selection, activeLine: line, activeCol: col };
      this.copySelection();
      return;
    }
    this.selection = null;
    if (anchor !== null && !suppressToggle) {
      this.invalidate();
      component.toggleTranscriptExpansion();
      this.requestRender();
    }
  }

  private beginPress(line: number, col: number): void {
    this.pressAnchor = { line, col };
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
    const suppressOpen = this.pressDismissesSelection;
    this.pressDismissesSelection = false;
    if (this.selection !== null && this.selectionStarted) {
      this.selection = { ...this.selection, activeLine: line, activeCol: col };
      this.copySelection();
      return;
    }
    this.selection = null;
    if (anchor !== null && !suppressOpen) {
      this.openRowAtLine(anchor.line);
    }
  }

  private clearSelection(): void {
    this.selection = null;
    this.pressAnchor = null;
    this.selectionStarted = false;
    this.copyState = "idle";
  }

  private openRowAtLine(line: number): void {
    const index = Math.max(
      0,
      Math.min(Math.floor(line), Math.max(0, this.renderedLineRows.length - 1)),
    );
    const row = this.renderedLineRows[index];
    if (row === undefined) return;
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
      parts.push(sliceColumns(text, start, end));
    }
    return parts.join("\n");
  }
}
