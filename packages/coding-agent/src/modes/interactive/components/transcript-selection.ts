import {
  type Component,
  type PointerIntent,
  truncateToWidth,
  visibleWidth,
  getGraphemeSegmenter,
} from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { stripAnsi } from "../../../utils/ansi.ts";
import { copyToClipboard } from "../../../utils/clipboard.ts";

const SELECT_DRAG_THRESHOLD = 1;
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

export interface TranscriptExpandable {
  toggleTranscriptExpansion(): void;
}

export function isTranscriptExpandable(
  component: Component,
): component is Component & TranscriptExpandable {
  return (
    typeof component === "object" &&
    component !== null &&
    "toggleTranscriptExpansion" in component &&
    typeof component.toggleTranscriptExpansion === "function"
  );
}

export interface TranscriptSelectionHost {
  getRenderedRawLines(): readonly string[];
  getRenderedLineRows(): readonly number[];
  getRenderedLineOffset(): number;
  getRenderedColumns(): number;
  lineAt(line: number): string | undefined;
  rowComponent(row: number): Component | undefined;
  openRow(row: number): void;
  scrollBy(delta: -1 | 1): void;
  invalidate(): void;
  requestRender(): void;
  paintLine(line: string, columns: number): string;
}

/** Owns transcript text selection so the render/cache component stays small. */
export class TranscriptSelectionController {
  private readonly host: TranscriptSelectionHost;
  private readonly copy: (text: string) => Promise<void>;
  private selection: TranscriptSelection | null = null;
  private pressAnchor: { readonly line: number; readonly col: number } | null = null;
  private pressCopyMode = false;
  private pressDismissesSelection = false;
  private selectionStarted = false;
  private copyState: "idle" | "copied" | "failed" = "idle";
  private plainLineCache: Array<string | undefined> = [];

  constructor(
    host: TranscriptSelectionHost,
    copy: (text: string) => Promise<void> = copyToClipboard,
  ) {
    this.host = host;
    this.copy = copy;
  }

  isActive(): boolean {
    return this.selection !== null;
  }

  clear(): void {
    this.selection = null;
    this.pressAnchor = null;
    this.pressCopyMode = false;
    this.selectionStarted = false;
    this.copyState = "idle";
    this.plainLineCache = [];
  }

  clearIfColumnsChanged(columns: number): void {
    if (this.selection !== null && this.host.getRenderedColumns() !== columns) this.clear();
  }

  paint(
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
          const tag = this.copyState === "copied" ? " · copied" : " · copy failed";
          const reserved = Math.max(1, columns - visibleWidth(tag));
          painted = truncateToWidth(painted, reserved, "") + theme.fg("dim", tag);
        }
        return theme.surfaceFor("transcript", painted, columns);
      }
      return this.host.paintLine(line, columns);
    });
  }

  handleSurfacePointer(intent: PointerIntent): void {
    switch (intent.kind) {
      case "scroll":
        this.host.scrollBy(intent.delta === -1 ? 1 : -1);
        return;
      case "activate":
        this.beginPress(
          intent.row + this.host.getRenderedLineOffset(),
          intent.column,
          intent.copyMode === true,
        );
        return;
      case "drag":
        if (intent.phase === "move") {
          this.extendSelection(intent.row + this.host.getRenderedLineOffset(), intent.column);
        } else {
          this.finishDrag(intent.row + this.host.getRenderedLineOffset(), intent.column);
        }
        return;
      case "dismiss":
        this.clear();
        return;
      case "hover":
        return;
    }
  }

  handleExpandablePointer(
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
        this.clear();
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
      this.host.invalidate();
      component.toggleTranscriptExpansion();
      this.host.requestRender();
    }
  }

  private beginPress(line: number, col: number, copyMode = false): void {
    this.pressAnchor = { line, col };
    this.pressCopyMode = copyMode;
    this.selectionStarted = false;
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
    if (anchor !== null && !suppressOpen && !copyMode) this.openRowAtLine(anchor.line);
  }

  private openRowAtLine(line: number): void {
    const localLine = line - this.host.getRenderedLineOffset();
    const lineRows = this.host.getRenderedLineRows();
    const index = Math.max(0, Math.min(Math.floor(localLine), Math.max(0, lineRows.length - 1)));
    const row = lineRows[index];
    if (row === undefined) return;
    const component = this.host.rowComponent(row);
    if (component !== undefined && isTranscriptExpandable(component)) {
      this.host.invalidate();
      component.toggleTranscriptExpansion();
      this.host.requestRender();
      return;
    }
    this.host.openRow(row);
  }

  private copySelection(): void {
    const selection = this.selection;
    if (selection === null) return;
    const text = this.selectedText(selection);
    if (text.length === 0) return;
    const settle = (state: "copied" | "failed"): void => {
      if (this.selection !== selection) return;
      this.copyState = state;
      this.host.requestRender();
    };
    void this.copy(text).then(
      () => settle("copied"),
      () => settle("failed"),
    );
  }

  private plainLineAt(index: number): string | undefined {
    const localIndex = index - this.host.getRenderedLineOffset();
    const raw = this.host.getRenderedRawLines()[localIndex] ?? this.host.lineAt(index);
    if (raw === undefined) return undefined;
    const cached = this.plainLineCache[localIndex];
    if (cached !== undefined) return cached;
    const text = raw.includes("\x1b_") ? "" : stripAnsi(raw);
    if (localIndex >= 0 && localIndex < this.plainLineCache.length + 1) {
      this.plainLineCache[localIndex] = text;
    }
    return text;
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
      } else if (lineIndex === topLine) start = topCol;
      else if (lineIndex === bottomLine) end = bottomCol;
      parts.push(sliceColumns(text, start, end).trimEnd());
    }
    return parts.join("\n");
  }
}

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
    while (textEnd < line.length && ANSI_OR_OSC.exec(line.slice(textEnd)) === null) textEnd += 1;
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
