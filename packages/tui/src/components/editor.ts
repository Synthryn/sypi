import {
  isAutocompleteItemDisabled,
  type AutocompleteItem,
  type AutocompleteProvider,
  type AutocompleteRequestSnapshot,
  type AutocompleteSuggestions,
} from "../autocomplete.ts";
import type { CancelClaim } from "../cancel-resolver.ts";
import type { EditorDraftSnapshot } from "../editor-component.ts";
import { getKeybindings } from "../keybindings.ts";
import { decodePrintableKey, matchesKey } from "../keys.ts";
import { KillRing } from "../kill-ring.ts";
import type { PointerPolicy, TuiInputEvent, TuiInputLayer } from "../input-authority.ts";
import type { RenderContext } from "../pointer-regions.ts";
import {
  type Component,
  CURSOR_MARKER,
  type Focusable,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
} from "../tui.ts";
import { UndoStack } from "../undo-stack.ts";
import {
  cjkBreakRegex,
  getGraphemeSegmenter,
  getWordSegmenter,
  isWhitespaceChar,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "../utils.ts";
import { findWordBackward, findWordForward } from "../word-navigation.ts";
import { SelectList, type SelectListLayoutOptions, type SelectListTheme } from "./select-list.ts";

const graphemeSegmenter = getGraphemeSegmenter();
const wordSegmenter = getWordSegmenter();

/** Regex matching paste markers like `[paste #1 +123 lines]` or `[paste #2 1234 chars]`. */
const PASTE_MARKER_REGEX = /\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]/g;

/** Non-global version for single-segment testing. */
const PASTE_MARKER_SINGLE = /^\[paste #(\d+)( (\+\d+ lines|\d+ chars))?\]$/;

// ESC-led pattern built from the ESC code point so no control char appears
// literally in a regex (no-control-regex).
const ESC = "\x1b";
const CSI_U_CTRL_PASTE_PATTERN = new RegExp(`${ESC}\\[(\\d+);5u`, "g");

/** Check if a segment is a paste marker (i.e. was merged by segmentWithMarkers). */
function isPasteMarker(segment: string): boolean {
  return segment.length >= 10 && PASTE_MARKER_SINGLE.test(segment);
}

/**
 * A segmenter that wraps Intl.Segmenter and merges graphemes that fall
 * within paste markers into single atomic segments.  This makes cursor
 * movement, deletion, word-wrap, etc. treat paste markers as single units.
 *
 * Only markers whose numeric ID exists in `validIds` are merged.
 */
function segmentWithMarkers(
  text: string,
  baseSegmenter: Intl.Segmenter,
  validIds: Set<number>,
): Iterable<Intl.SegmentData> {
  // Fast path: no paste markers in the text or no valid IDs.
  if (validIds.size === 0 || !text.includes("[paste #")) {
    return baseSegmenter.segment(text);
  }

  // Find all marker spans with valid IDs.
  const markers: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(PASTE_MARKER_REGEX)) {
    const idString = m[1];
    if (idString === undefined) continue;
    const id = Number.parseInt(idString, 10);
    if (!validIds.has(id)) continue;
    markers.push({ start: m.index, end: m.index + m[0].length });
  }
  if (markers.length === 0) {
    return baseSegmenter.segment(text);
  }

  // Build merged segment list.
  const baseSegments = baseSegmenter.segment(text);
  const result: Intl.SegmentData[] = [];
  let markerIdx = 0;

  for (const seg of baseSegments) {
    // Skip past markers that are entirely before this segment.
    while (markerIdx < markers.length) {
      const priorMarker = markers[markerIdx];
      if (priorMarker === undefined || priorMarker.end > seg.index) break;
      markerIdx++;
    }

    const marker = markerIdx < markers.length ? markers[markerIdx] : null;

    if (marker && seg.index >= marker.start && seg.index < marker.end) {
      // This segment falls inside a marker.
      // If this is the first segment of the marker, emit a merged segment.
      if (seg.index === marker.start) {
        const markerText = text.slice(marker.start, marker.end);
        result.push({
          segment: markerText,
          index: marker.start,
          input: text,
        });
      }
      // Otherwise skip (already merged into the first segment).
    } else {
      result.push(seg);
    }
  }

  return result;
}

function firstSegment(segments: Iterable<Intl.SegmentData>): Intl.SegmentData | undefined {
  const next = segments[Symbol.iterator]().next();
  return next.done ? undefined : next.value;
}

function lastSegment(segments: Iterable<Intl.SegmentData>): Intl.SegmentData | undefined {
  let last: Intl.SegmentData | undefined;
  for (const segment of segments) last = segment;
  return last;
}

/**
 * Represents a chunk of text for word-wrap layout.
 * Tracks both the text content and its position in the original line.
 */
export interface TextChunk {
  text: string;
  startIndex: number;
  endIndex: number;
}

/**
 * Split a line into word-wrapped chunks.
 * Wraps at word boundaries when possible, falling back to character-level
 * wrapping for words longer than the available width.
 *
 * @param line - The text line to wrap
 * @param maxWidth - Maximum visible width per chunk
 * @param preSegmented - Optional pre-segmented graphemes (e.g. with paste-marker awareness).
 *                       When omitted the default Intl.Segmenter is used.
 * @returns Array of chunks with text and position information
 */
export function wordWrapLine(
  line: string,
  maxWidth: number,
  preSegmented?: Intl.SegmentData[],
): TextChunk[] {
  if (!line || maxWidth <= 0) {
    return [{ text: "", startIndex: 0, endIndex: 0 }];
  }

  const lineWidth = visibleWidth(line);
  if (lineWidth <= maxWidth) {
    return [{ text: line, startIndex: 0, endIndex: line.length }];
  }

  const chunks: TextChunk[] = [];
  const segments = preSegmented ?? [...graphemeSegmenter.segment(line)];

  let currentWidth = 0;
  let chunkStart = 0;

  // Wrap opportunity: the position after the last whitespace before a non-whitespace
  // grapheme, i.e. where a line break is allowed.
  let wrapOppIndex = -1;
  let wrapOppWidth = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === undefined) continue;
    const grapheme = seg.segment;
    const gWidth = visibleWidth(grapheme);
    const charIndex = seg.index;
    const isWs = !isPasteMarker(grapheme) && isWhitespaceChar(grapheme);

    // Overflow check before advancing.
    if (currentWidth + gWidth > maxWidth) {
      if (wrapOppIndex >= 0 && currentWidth - wrapOppWidth + gWidth <= maxWidth) {
        // Backtrack to last wrap opportunity (the remaining content
        // plus the current grapheme still fits within maxWidth).
        chunks.push({
          text: line.slice(chunkStart, wrapOppIndex),
          startIndex: chunkStart,
          endIndex: wrapOppIndex,
        });
        chunkStart = wrapOppIndex;
        currentWidth -= wrapOppWidth;
      } else if (chunkStart < charIndex) {
        // No viable wrap opportunity: force-break at current position.
        // This also handles the case where backtracking to a word
        // boundary wouldn't help because the remaining content plus
        // the current grapheme (e.g. a wide character) still exceeds
        // maxWidth.
        chunks.push({
          text: line.slice(chunkStart, charIndex),
          startIndex: chunkStart,
          endIndex: charIndex,
        });
        chunkStart = charIndex;
        currentWidth = 0;
      }
      wrapOppIndex = -1;
    }

    if (gWidth > maxWidth) {
      // Single atomic segment wider than maxWidth (e.g. paste marker
      // in a narrow terminal). Re-wrap it at grapheme granularity.

      // The segment remains logically atomic for cursor movement and editing.
      // The split is purely visual for word-wrap layout.
      const subChunks = wordWrapLine(grapheme, maxWidth);
      for (let j = 0; j < subChunks.length - 1; j++) {
        const sc = subChunks[j];
        if (sc === undefined) continue;
        chunks.push({
          text: sc.text,
          startIndex: charIndex + sc.startIndex,
          endIndex: charIndex + sc.endIndex,
        });
      }
      const last = subChunks[subChunks.length - 1];
      if (last === undefined) continue;
      chunkStart = charIndex + last.startIndex;
      currentWidth = visibleWidth(last.text);
      wrapOppIndex = -1;
      continue;
    }

    // Advance.
    currentWidth += gWidth;

    // Record wrap opportunity: whitespace followed by non-whitespace
    // (multiple spaces join; the break point is after the last space),
    // or at a boundary where either side is CJK (CJK allows breaking
    // between any adjacent characters).
    const next = segments[i + 1];
    if (isWs && next && (isPasteMarker(next.segment) || !isWhitespaceChar(next.segment))) {
      wrapOppIndex = next.index;
      wrapOppWidth = currentWidth;
    } else if (!isWs && next && !isWhitespaceChar(next.segment)) {
      const isCjk = !isPasteMarker(grapheme) && cjkBreakRegex.test(grapheme);
      const nextIsCjk = !isPasteMarker(next.segment) && cjkBreakRegex.test(next.segment);
      if (isCjk || nextIsCjk) {
        wrapOppIndex = next.index;
        wrapOppWidth = currentWidth;
      }
    }
  }

  // Push final chunk.
  chunks.push({ text: line.slice(chunkStart), startIndex: chunkStart, endIndex: line.length });

  return chunks;
}

interface EditorState {
  lines: string[];
  cursorLine: number;
  cursorCol: number;
}

/** Undo snapshot: editor text state plus the paste registry. */
interface EditorSnapshot {
  state: EditorState;
  pastes: Map<number, string>;
  pasteCounter: number;
}

interface LayoutLine {
  text: string;
  hasCursor: boolean;
  cursorPos?: number;
}

export interface EditorTheme {
  borderColor: (str: string) => string;
  selectList: SelectListTheme;
  composer?: {
    frame: (text: string) => string;
    label: (text: string) => string;
    hint: (text: string) => string;
  };
}

export interface EditorOptions {
  paddingX?: number;
  autocompleteMaxVisible?: number;
  historyLimit?: number;
}

const COMMAND_PALETTE_SELECT_LIST_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 32,
};

const PALETTE_FRAME = {
  topLeft: "╭",
  topRight: "╮",
  bottomLeft: "╰",
  bottomRight: "╯",
  horizontal: "─",
  vertical: "│",
} as const;
const PALETTE_FRAME_ROWS = 2;
const PALETTE_MAX_WIDTH = 72;
const PALETTE_SIDE_MARGIN = 2;
const PALETTE_FRAME_MIN_WIDTH = 5;

const ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS = 20;
const DEFAULT_HISTORY_LIMIT = 100;
const MAX_HISTORY_LIMIT = 500;

function normalizeHistoryLimit(limit: number): number {
  return Number.isFinite(limit)
    ? Math.max(0, Math.min(MAX_HISTORY_LIMIT, Math.floor(limit)))
    : DEFAULT_HISTORY_LIMIT;
}
const DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS = ["@", "#"];

function isCommandPalettePrefix(prefix: string): boolean {
  return (
    prefix.startsWith("/") ||
    prefix.startsWith("$") ||
    prefix.startsWith("!") ||
    prefix.startsWith(":") ||
    prefix.startsWith(">")
  );
}

function escapeCharacterClass(value: string): string {
  return value.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
}

function buildTriggerPattern(triggerCharacters: string[]): RegExp {
  return new RegExp(`(?:^|[\\s])[${triggerCharacters.map(escapeCharacterClass).join("")}][^\\s]*$`);
}

function buildDebouncePattern(triggerCharacters: string[]): RegExp {
  const escapedWithoutAt = triggerCharacters
    .filter((character) => character !== "@")
    .map(escapeCharacterClass);
  return new RegExp(`(?:^|[ \\t])(?:@(?:"[^"]*|[^\\s]*)|[${escapedWithoutAt.join("")}][^\\s]*)$`);
}

function sanitizePastedText(text: string): { text: string; lineCount: number } {
  const chunks: string[] = [];
  let sourceStart = 0;
  let index = 0;
  let lineCount = 1;

  while (index < text.length) {
    const character = text[index];
    const code = character?.charCodeAt(0) ?? 0;
    if (code >= 32 && character !== "\t") {
      index += 1;
      continue;
    }

    if (index > sourceStart) chunks.push(text.slice(sourceStart, index));
    if (character === "\r") {
      chunks.push("\n");
      lineCount += 1;
      index += text[index + 1] === "\n" ? 2 : 1;
    } else if (character === "\n") {
      chunks.push("\n");
      lineCount += 1;
      index += 1;
    } else if (character === "\t") {
      chunks.push("    ");
      index += 1;
    } else {
      index += 1;
    }
    sourceStart = index;
  }

  if (sourceStart < text.length) chunks.push(text.slice(sourceStart));
  return { text: chunks.join(""), lineCount };
}

function createScrollBorder(direction: "↑" | "↓", hiddenLineCount: number, width: number): string {
  const availableWidth = Math.max(0, width);
  const indicator = `─── ${direction} ${hiddenLineCount} more `;
  const remaining = availableWidth - visibleWidth(indicator);
  if (remaining >= 0) return indicator + "─".repeat(remaining);

  const ellipsis = "...".slice(0, availableWidth);
  const indicatorWidth = availableWidth - visibleWidth(ellipsis);
  return sliceByColumn(indicator, 0, indicatorWidth, true) + ellipsis;
}

/** Renders autocomplete above the composer without changing the editor layout. */
class AutocompleteOverlayList implements Component {
  private readonly getList: () => SelectList | undefined;
  private readonly getPaddingX: () => number;
  private readonly getMaxVisible: () => number;
  private readonly framed: boolean;
  private readonly getTitle: () => string;
  private readonly getBorderColor: () => (text: string) => string;
  private readonly styleTitle: (text: string) => string;
  private readonly styleHint: (text: string) => string;

  constructor(
    getList: () => SelectList | undefined,
    getPaddingX: () => number,
    getMaxVisible: () => number,
    framed: boolean,
    getTitle: () => string,
    getBorderColor: () => (text: string) => string,
    styleTitle: (text: string) => string,
    styleHint: (text: string) => string,
  ) {
    this.getList = getList;
    this.getPaddingX = getPaddingX;
    this.getMaxVisible = getMaxVisible;
    this.framed = framed;
    this.getTitle = getTitle;
    this.getBorderColor = getBorderColor;
    this.styleTitle = styleTitle;
    this.styleHint = styleHint;
  }

  invalidate(): void {}

  render(width: number, context?: RenderContext): string[] {
    return this.renderViewport(width, Number.POSITIVE_INFINITY, context);
  }

  renderViewport(width: number, rows: number, context?: RenderContext): string[] {
    const list = this.getList();
    if (list === undefined) return [];
    const maxRows = Number.isFinite(rows) ? Math.max(0, Math.floor(rows)) : undefined;
    if (maxRows === 0) return [];
    if (!this.framed || width < PALETTE_FRAME_MIN_WIDTH) {
      return this.renderList(list, width, context, this.getPaddingX(), maxRows);
    }

    const frameWidth = Math.max(1, Math.floor(width));
    const innerWidth = Math.max(1, frameWidth - 4);
    const paddingX = Math.min(
      Math.max(0, this.getPaddingX()),
      Math.max(0, Math.floor((innerWidth - 1) / 2)),
    );
    const contentWidth = Math.max(1, innerWidth - paddingX * 2);
    const title = this.styleTitle(frameWidth < 22 ? "commands" : this.getTitle());
    const hint = this.styleHint(this.getFooterHint(innerWidth));
    const top = this.renderEdge(frameWidth, title, PALETTE_FRAME.topLeft, PALETTE_FRAME.topRight);
    const bottom = this.renderEdge(
      frameWidth,
      hint,
      PALETTE_FRAME.bottomLeft,
      PALETTE_FRAME.bottomRight,
    );
    if (maxRows !== undefined && maxRows < PALETTE_FRAME_ROWS) return [];

    const bodyRows = maxRows === undefined ? undefined : maxRows - PALETTE_FRAME_ROWS;
    const listLines =
      bodyRows === 0
        ? []
        : this.renderList(list, contentWidth, context?.offset(1, 2 + paddingX), 0, bodyRows);
    const bodyLines =
      bodyRows === 0 ? [] : (listLines.length > 0 ? listLines : [""]).slice(0, bodyRows);

    return [
      top,
      ...bodyLines.map((line) => this.renderBodyLine(line, frameWidth, contentWidth, paddingX)),
      bottom,
    ];
  }

  private renderList(
    list: SelectList,
    width: number,
    context?: RenderContext,
    padding = this.getPaddingX(),
    maxRows?: number,
  ): string[] {
    const paddingX = Math.max(0, padding);
    const contentWidth = Math.max(1, width - paddingX * 2);
    const leftPadding = " ".repeat(paddingX);
    const rightPadding = leftPadding;
    const result: string[] = [];
    const previousMaxVisible = maxRows === undefined ? undefined : this.getMaxVisible();
    if (maxRows !== undefined) list.setMaxVisible(Math.max(1, Math.floor(maxRows)));
    let listLines: string[] = [];
    try {
      listLines = list.render(contentWidth, context?.offset(0, paddingX));
    } finally {
      if (previousMaxVisible !== undefined) list.setMaxVisible(previousMaxVisible);
    }
    for (const line of listLines) {
      const lineWidth = visibleWidth(line);
      const linePadding = " ".repeat(Math.max(0, contentWidth - lineWidth));
      result.push(`${leftPadding}${line}${linePadding}${rightPadding}`);
    }
    return maxRows === undefined ? result : result.slice(0, maxRows);
  }

  private renderBodyLine(
    line: string,
    frameWidth: number,
    contentWidth: number,
    paddingX: number,
  ): string {
    const clipped = truncateToWidth(line, contentWidth, "…");
    const contentPadding = " ".repeat(Math.max(0, contentWidth - visibleWidth(clipped)));
    const horizontalPadding = " ".repeat(paddingX);
    const left = `${PALETTE_FRAME.vertical} ${horizontalPadding}`;
    const right = `${horizontalPadding} ${PALETTE_FRAME.vertical}`;
    const body = `${left}${clipped}${contentPadding}${right}`;
    const bodyWidth = visibleWidth(body);
    return `${this.borderColor(left)}${clipped}${contentPadding}${this.borderColor(right)}${" ".repeat(
      Math.max(0, frameWidth - bodyWidth),
    )}`;
  }

  private renderEdge(width: number, label: string, left: string, right: string): string {
    const innerWidth = Math.max(0, width - 2);
    const clippedLabel = truncateToWidth(label, innerWidth, "");
    const labelWidth = visibleWidth(clippedLabel);
    const remaining = Math.max(0, innerWidth - labelWidth);

    if (labelWidth > 0 && remaining >= 3) {
      const leftRule = `${left}${PALETTE_FRAME.horizontal} `;
      const rightRule = ` ${PALETTE_FRAME.horizontal.repeat(remaining - 3)}${right}`;
      return `${this.borderColor(leftRule)}${clippedLabel}${this.borderColor(rightRule)}`;
    }

    return `${this.borderColor(left)}${clippedLabel}${this.borderColor(
      `${PALETTE_FRAME.horizontal.repeat(remaining)}${right}`,
    )}`;
  }

  private getFooterHint(width: number): string {
    const candidates = [
      "↑↓/wheel move · enter/click select · esc close",
      "↑↓/wheel · enter/click · esc",
      "enter/click · esc",
      "enter/esc",
      "click/enter",
      "esc",
    ];
    return candidates.find((candidate) => visibleWidth(candidate) <= width) ?? "esc";
  }

  private borderColor(text: string): string {
    return this.getBorderColor()(text);
  }
}

export class Editor implements Component, Focusable {
  private state: EditorState = {
    lines: [""],
    cursorLine: 0,
    cursorCol: 0,
  };

  /** Focusable interface - set by TUI when focus changes */
  focused: boolean = false;

  protected tui: TUI;
  private theme: EditorTheme;
  private paddingX: number = 0;

  // Store last render width for cursor navigation
  private lastWidth: number = 80;
  private textRevision = 0;
  private layoutCache?: {
    readonly width: number;
    readonly revision: number;
    readonly cursorLine: number;
    readonly cursorCol: number;
    readonly lines: LayoutLine[];
  };
  private visualLineMapCache?: {
    readonly width: number;
    readonly revision: number;
    readonly lines: Array<{ logicalLine: number; startCol: number; length: number }>;
  };

  // Vertical scrolling support
  private scrollOffset: number = 0;

  // Border color (can be changed dynamically)
  public borderColor: (str: string) => string;

  // Autocomplete support
  private autocompleteProvider?: AutocompleteProvider;
  private autocompleteTriggerCharacters = [...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS];
  private autocompleteTriggerPattern = buildTriggerPattern(this.autocompleteTriggerCharacters);
  private autocompleteDebouncePattern = buildDebouncePattern(this.autocompleteTriggerCharacters);
  private autocompleteList?: SelectList;
  private autocompleteState: "regular" | "force" | null = null;
  private autocompletePrefix: string = "";
  private autocompleteMaxVisible: number = 5;
  private autocompleteAbort?: AbortController;
  private autocompleteDebounceTimer?: ReturnType<typeof setTimeout>;
  private autocompleteRequestTask: Promise<void> = Promise.resolve();
  private autocompleteRequestPending: boolean = false;
  private autocompleteStartToken: number = 0;
  private autocompleteRequestId: number = 0;
  private isDisposed: boolean = false;

  // Palette overlay state: command launchers share one framed board; file and
  // symbol completion retain the compact overlay.
  private lastRenderHeight: number = 0;
  private paletteOverlayOptions: OverlayOptions | undefined;
  private paletteOverlayHandle: OverlayHandle | undefined;
  private paletteOverlayFramed = false;

  // Paste tracking for large pastes
  private pastes: Map<number, string> = new Map();
  private pasteCounter: number = 0;

  // Bracketed paste mode buffering
  private pasteBuffer: string = "";
  private isInPaste: boolean = false;

  // Prompt history for up/down navigation
  private history: string[] = [];
  private historyLimit: number;
  private historyIndex: number = -1; // -1 = not browsing, 0 = most recent, 1 = older, etc.
  private historyDraft: EditorState | null = null;

  // Kill ring for Emacs-style kill/yank operations
  private killRing = new KillRing();
  private lastAction: "kill" | "yank" | "type-word" | null = null;

  // Character jump mode
  private jumpMode: "forward" | "backward" | null = null;

  // Preferred visual column for vertical cursor movement (sticky column)
  private preferredVisualCol: number | null = null;

  // When the cursor is snapped to the start of an atomic segment, e.g. a
  // paste marker, cursorCol no longer reflects where the cursor would have
  // landed. This field stores the pre-snap cursorCol so that the next
  // vertical move can resolve it to a visual column on whatever VL it belongs
  // to.
  private snappedFromCursorCol: number | null = null;

  // Undo support
  private undoStack = new UndoStack<EditorSnapshot>();
  private redoStack = new UndoStack<EditorSnapshot>();

  public onSubmit?: (text: string) => void;
  public onChange?: (text: string) => void;
  public disableSubmit: boolean = false;
  readonly inputLayer: TuiInputLayer;
  readonly cancelClaim: CancelClaim;

  constructor(tui: TUI, theme: EditorTheme, options: EditorOptions = {}) {
    this.tui = tui;
    this.theme = theme;
    this.borderColor = theme.borderColor;
    this.historyLimit = normalizeHistoryLimit(options.historyLimit ?? DEFAULT_HISTORY_LIMIT);
    const paddingX = options.paddingX ?? 0;
    this.paddingX = Number.isFinite(paddingX) ? Math.max(0, Math.floor(paddingX)) : 0;
    const maxVisible = options.autocompleteMaxVisible ?? 5;
    this.autocompleteMaxVisible = Number.isFinite(maxVisible)
      ? Math.max(3, Math.min(20, Math.floor(maxVisible)))
      : 5;
    const pointerPolicy = (): PointerPolicy => (this.autocompleteState === null ? "none" : "full");
    this.inputLayer = {
      get pointerPolicy() {
        return pointerPolicy();
      },
      handleInput: (event) => this.handleTypedInput(event),
    };
    this.cancelClaim = {
      rung: "request",
      isActive: () => this.autocompleteRequestPending || this.autocompleteState !== null,
      settle: () => this.cancelAutocomplete(),
    };
  }

  /** Set of currently valid paste IDs, for marker-aware segmentation. */
  private validPasteIds(): Set<number> {
    return new Set(this.pastes.keys());
  }

  /** Segment text with paste-marker awareness, only merging markers with valid IDs. */
  private segment(text: string, mode: "word" | "grapheme"): Iterable<Intl.SegmentData> {
    const baseSegmenter = mode === "word" ? wordSegmenter : graphemeSegmenter;
    if (this.pastes.size === 0 || !text.includes("[paste #")) return baseSegmenter.segment(text);
    return segmentWithMarkers(text, baseSegmenter, this.validPasteIds());
  }

  getPaddingX(): number {
    return this.paddingX;
  }

  setPaddingX(padding: number): void {
    const newPadding = Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) : 0;
    if (this.paddingX !== newPadding) {
      this.paddingX = newPadding;
      this.tui.requestRender();
    }
  }

  getAutocompleteMaxVisible(): number {
    return this.autocompleteMaxVisible;
  }

  setAutocompleteMaxVisible(maxVisible: number): void {
    const newMaxVisible = Number.isFinite(maxVisible)
      ? Math.max(3, Math.min(20, Math.floor(maxVisible)))
      : 5;
    if (this.autocompleteMaxVisible !== newMaxVisible) {
      this.autocompleteMaxVisible = newMaxVisible;
      this.tui.requestRender();
    }
  }

  getHistoryLimit(): number {
    return this.historyLimit;
  }

  setHistoryLimit(limit: number): void {
    const normalized = normalizeHistoryLimit(limit);
    if (this.historyLimit === normalized) return;
    this.historyLimit = normalized;
    this.history.splice(normalized);
    this.exitHistoryBrowsing();
  }

  setAutocompleteProvider(provider: AutocompleteProvider): void {
    if (this.isDisposed) return;
    // Swapping the provider (startup extension rebind) must not discard an
    // open or in-flight autocomplete: a pending request resolves against
    // the current provider when it runs (runAutocompleteRequest), and a
    // settled slash palette must not be cleared by the late rebind attach.
    // Refresh a settled palette against the new provider so extension
    // commands appear; leave an in-flight request to finish on its own.
    this.autocompleteProvider = provider;
    this.setAutocompleteTriggerCharacters(provider.triggerCharacters ?? []);
    if (this.autocompleteState !== null && this.autocompleteProvider) {
      this.updateAutocomplete();
    }
  }

  /**
   * Add a prompt to history for up/down arrow navigation.
   * Called after successful submission.
   */
  addToHistory(text: string): void {
    if (this.historyLimit === 0) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    // Don't add consecutive duplicates
    if (this.history.length > 0 && this.history[0] === trimmed) return;
    this.history.unshift(trimmed);
    this.history.splice(this.historyLimit);
  }

  /** Read-only composer history for host-owned fuzzy recall surfaces. */
  getHistory(): readonly string[] {
    return this.history;
  }

  private isEditorEmpty(): boolean {
    return this.state.lines.length === 1 && this.state.lines[0] === "";
  }

  private markTextChanged(): void {
    this.textRevision += 1;
    this.layoutCache = undefined;
    this.visualLineMapCache = undefined;
  }

  private isOnFirstVisualLine(): boolean {
    const visualLines = this.buildVisualLineMap(this.lastWidth);
    const currentVisualLine = this.findCurrentVisualLine(visualLines);
    return currentVisualLine === 0;
  }

  private isOnLastVisualLine(): boolean {
    const visualLines = this.buildVisualLineMap(this.lastWidth);
    const currentVisualLine = this.findCurrentVisualLine(visualLines);
    return currentVisualLine === visualLines.length - 1;
  }

  private navigateHistory(direction: 1 | -1): void {
    this.lastAction = null;
    if (this.history.length === 0) return;

    const newIndex = this.historyIndex - direction; // Up(-1) increases index, Down(1) decreases
    if (newIndex < -1 || newIndex >= this.history.length) return;

    // Capture state when first entering history browsing mode
    if (this.historyIndex === -1 && newIndex >= 0) {
      this.pushUndoSnapshot();
      this.historyDraft = structuredClone(this.state);
    }

    this.historyIndex = newIndex;

    if (this.historyIndex === -1) {
      const draft = this.historyDraft;
      this.historyDraft = null;
      if (draft) {
        this.state = draft;
        this.markTextChanged();
        this.preferredVisualCol = null;
        this.snappedFromCursorCol = null;
        this.scrollOffset = 0;
        if (this.onChange) this.onChange(this.getText());
      } else {
        this.setTextInternal("");
      }
    } else {
      this.setTextInternal(
        this.history[this.historyIndex] || "",
        direction === -1 ? "start" : "end",
      );
    }
  }

  private exitHistoryBrowsing(): void {
    this.historyIndex = -1;
    this.historyDraft = null;
  }

  /** Internal setText that doesn't reset history state - used by navigateHistory */
  private setTextInternal(text: string, cursorPlacement: "start" | "end" = "end"): void {
    this.markTextChanged();
    const lines = text.split("\n");
    this.state.lines = lines.length === 0 ? [""] : lines;
    this.state.cursorLine = cursorPlacement === "start" ? 0 : this.state.lines.length - 1;
    this.setCursorCol(
      cursorPlacement === "start" ? 0 : this.state.lines[this.state.cursorLine]?.length || 0,
    );
    // Reset scroll - render() will adjust to show cursor
    this.scrollOffset = 0;

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  invalidate(): void {}

  /** Style a rendered text segment without changing its visible width. */
  protected styleText(text: string, _fullText: string = text, _start: number = 0): string {
    return text;
  }

  render(width: number, context?: RenderContext): string[] {
    if (this.isDisposed) return [];
    const maxPadding = Math.max(0, Math.floor((width - 1) / 2));
    const paddingX = Math.min(this.paddingX, maxPadding);
    const contentWidth = Math.max(1, width - paddingX * 2);

    // Layout width: with padding the cursor can overflow into it,
    // without padding we reserve 1 column for the cursor.
    const layoutWidth = Math.max(1, contentWidth - (paddingX ? 0 : 1));

    // Store for cursor navigation (must match wrapping width)
    this.lastWidth = layoutWidth;

    const horizontal = this.borderColor("─");

    // Layout the text
    const layoutLines = this.layoutText(layoutWidth);

    // Calculate max visible lines: 30% of terminal height, minimum 5 lines
    const terminalRows = this.tui.terminal.rows;
    const maxVisibleLines = Math.max(5, Math.floor(terminalRows * 0.3));

    // Find the cursor line index in layoutLines
    let cursorLineIndex = layoutLines.findIndex((line) => line.hasCursor);
    if (cursorLineIndex === -1) cursorLineIndex = 0;

    // Adjust scroll offset to keep cursor visible
    if (cursorLineIndex < this.scrollOffset) {
      this.scrollOffset = cursorLineIndex;
    } else if (cursorLineIndex >= this.scrollOffset + maxVisibleLines) {
      this.scrollOffset = cursorLineIndex - maxVisibleLines + 1;
    }

    // Clamp scroll offset to valid range
    const maxScrollOffset = Math.max(0, layoutLines.length - maxVisibleLines);
    this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxScrollOffset));

    // Get visible lines slice
    const visibleLines = layoutLines.slice(this.scrollOffset, this.scrollOffset + maxVisibleLines);

    const result: string[] = [];
    const leftPadding = " ".repeat(paddingX);
    const rightPadding = leftPadding;

    // Render top border (with scroll indicator if scrolled down)
    if (this.scrollOffset > 0) {
      const border = createScrollBorder("↑", this.scrollOffset, width);
      result.push(this.borderColor(border));
    } else {
      result.push(horizontal.repeat(width));
    }

    // Render each visible layout line
    // Emit hardware cursor marker when focused so TUI can position the
    // hardware cursor for IME candidate-window placement even while
    // autocomplete (e.g. slash-command menu) is visible.
    const emitCursorMarker = this.focused;

    for (const layoutLine of visibleLines) {
      let displayText = layoutLine.text;
      let lineVisibleWidth = visibleWidth(layoutLine.text);
      let cursorInPadding = false;
      const styleText = (text: string, start: number): string =>
        this.styleText(text, layoutLine.text, start);

      // Add cursor if this line has it
      if (layoutLine.hasCursor && layoutLine.cursorPos !== undefined) {
        const before = displayText.slice(0, layoutLine.cursorPos);
        const after = displayText.slice(layoutLine.cursorPos);

        // Hardware cursor marker (zero-width, emitted before fake cursor for IME positioning)
        const marker = emitCursorMarker ? CURSOR_MARKER : "";

        if (after.length > 0) {
          // Cursor is on a character (grapheme) - replace it with highlighted version
          // Get the first grapheme from 'after'
          const firstGrapheme = firstSegment(this.segment(after, "grapheme"))?.segment ?? "";
          const restAfter = after.slice(firstGrapheme.length);
          const cursor = `\x1b[7m${firstGrapheme}\x1b[0m`;
          displayText =
            styleText(before, 0) +
            marker +
            cursor +
            styleText(restAfter, layoutLine.cursorPos + firstGrapheme.length);
          // lineVisibleWidth stays the same - we're replacing, not adding
        } else {
          // Cursor is at the end - add highlighted space
          const cursor = "\x1b[7m \x1b[0m";
          displayText = styleText(before, 0) + marker + cursor;
          lineVisibleWidth = lineVisibleWidth + 1;
          // If cursor overflows content width into the padding, flag it
          if (lineVisibleWidth > contentWidth && paddingX > 0) {
            cursorInPadding = true;
          }
        }
      } else {
        displayText = styleText(displayText, 0);
      }

      // Calculate padding based on actual visible width
      const padding = " ".repeat(Math.max(0, contentWidth - lineVisibleWidth));
      const lineRightPadding = cursorInPadding ? rightPadding.slice(1) : rightPadding;

      // Render the line (no side borders, just horizontal lines above and below)
      result.push(`${leftPadding}${displayText}${padding}${lineRightPadding}`);
    }

    // Render bottom border (with scroll indicator if more content below)
    const linesBelow = layoutLines.length - (this.scrollOffset + visibleLines.length);
    if (linesBelow > 0) {
      const border = createScrollBorder("↓", linesBelow, width);
      result.push(this.borderColor(border));
    } else {
      result.push(horizontal.repeat(width));
    }

    // The autocomplete palette renders as an overlay (see
    // showAutocompleteOverlay), never inside the editor's own layout.
    this.lastRenderHeight = result.length;
    context?.setBounds?.({ width, height: result.length }, this);
    if (this.paletteOverlayOptions !== undefined) {
      this.paletteOverlayOptions.offsetY = -(this.lastRenderHeight + 1);
      this.paletteOverlayOptions.width = this.paletteOverlayFramed
        ? this.getPaletteWidth(width)
        : width;
    }

    return result;
  }

  handleInput(data: string): void {
    if (this.isDisposed) return;
    const kb = getKeybindings();
    const isAutocompleteNavigation =
      this.autocompleteState !== null &&
      (kb.matches(data, "tui.select.cancel") ||
        kb.matches(data, "tui.select.up") ||
        kb.matches(data, "tui.select.down") ||
        kb.matches(data, "tui.input.tab") ||
        kb.matches(data, "tui.select.confirm"));
    if (!isAutocompleteNavigation) {
      this.cancelAutocompleteRequest();
    }

    // Handle character jump mode (awaiting next character to jump to)
    if (this.jumpMode !== null) {
      // Cancel if the hotkey is pressed again
      if (
        kb.matches(data, "tui.editor.jumpForward") ||
        kb.matches(data, "tui.editor.jumpBackward")
      ) {
        this.jumpMode = null;
        return;
      }

      const printable = decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 ? data : undefined);
      if (printable !== undefined) {
        // Printable character - perform the jump
        const direction = this.jumpMode;
        this.jumpMode = null;
        this.jumpToChar(printable, direction);
        return;
      }

      // Control character - cancel and fall through to normal handling
      this.jumpMode = null;
    }

    // Handle bracketed paste mode
    if (data.includes("\x1b[200~")) {
      this.isInPaste = true;
      this.pasteBuffer = "";
      data = data.replace("\x1b[200~", "");
    }

    if (this.isInPaste) {
      this.pasteBuffer += data;
      const endIndex = this.pasteBuffer.indexOf("\x1b[201~");
      if (endIndex !== -1) {
        const pasteContent = this.pasteBuffer.substring(0, endIndex);
        if (pasteContent.length > 0) {
          this.handlePaste(pasteContent);
        }
        this.isInPaste = false;
        const remaining = this.pasteBuffer.substring(endIndex + 6);
        this.pasteBuffer = "";
        if (remaining.length > 0) {
          this.handleInput(remaining);
        }
        return;
      }
      return;
    }

    // Ctrl+C - let parent handle (exit/clear)
    if (kb.matches(data, "tui.input.copy")) {
      return;
    }

    // Undo
    if (kb.matches(data, "tui.editor.undo")) {
      this.undo();
      return;
    }
    if (kb.matches(data, "tui.editor.redo")) {
      this.redo();
      return;
    }

    // Handle autocomplete mode
    if (this.autocompleteState && this.autocompleteList) {
      if (kb.matches(data, "tui.select.cancel")) {
        // The palette closes over the draft that opened it: the legend promises
        // "esc close", and a wiped composer loses text the user still wants.
        this.cancelAutocomplete();
        return;
      }

      if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down")) {
        this.autocompleteList.handleInput(data);
        return;
      }

      if (kb.matches(data, "tui.input.tab")) {
        this.acceptAutocomplete("tab");
        return;
      }

      if (kb.matches(data, "tui.select.confirm")) {
        this.acceptAutocomplete("confirm");
        return;
      }
    }

    // Tab - trigger completion
    if (kb.matches(data, "tui.input.tab") && !this.autocompleteState) {
      this.handleTabCompletion();
      return;
    }

    // Deletion actions
    if (kb.matches(data, "tui.editor.deleteToLineEnd")) {
      this.deleteToEndOfLine();
      return;
    }
    if (kb.matches(data, "tui.editor.deleteToLineStart")) {
      this.deleteToStartOfLine();
      return;
    }
    if (kb.matches(data, "tui.editor.deleteWordBackward")) {
      this.deleteWordBackwards();
      return;
    }
    if (kb.matches(data, "tui.editor.deleteWordForward")) {
      this.deleteWordForward();
      return;
    }
    if (kb.matches(data, "tui.editor.deleteCharBackward") || matchesKey(data, "shift+backspace")) {
      this.handleBackspace();
      return;
    }
    if (kb.matches(data, "tui.editor.deleteCharForward") || matchesKey(data, "shift+delete")) {
      this.handleForwardDelete();
      return;
    }

    // Kill ring actions
    if (kb.matches(data, "tui.editor.yank")) {
      this.yank();
      return;
    }
    if (kb.matches(data, "tui.editor.yankPop")) {
      this.yankPop();
      return;
    }

    // Cursor movement actions
    if (kb.matches(data, "tui.editor.cursorLineStart")) {
      this.moveToLineStart();
      return;
    }
    if (kb.matches(data, "tui.editor.cursorLineEnd")) {
      this.moveToLineEnd();
      return;
    }
    if (kb.matches(data, "tui.editor.cursorWordLeft")) {
      this.moveWordBackwards();
      return;
    }
    if (kb.matches(data, "tui.editor.cursorWordRight")) {
      this.moveWordForwards();
      return;
    }

    // New line
    if (
      kb.matches(data, "tui.input.newLine") ||
      (data.charCodeAt(0) === 10 && data.length > 1) ||
      data === "\x1b\r" ||
      data === "\x1b[13;2~" ||
      (data.length > 1 && data.includes("\x1b") && data.includes("\r")) ||
      (data === "\n" && data.length === 1)
    ) {
      if (this.shouldSubmitOnBackslashEnter(data, kb)) {
        this.handleBackspace();
        this.submitValue();
        return;
      }
      this.addNewLine();
      return;
    }

    // Submit (Enter)
    if (kb.matches(data, "tui.input.submit")) {
      if (this.disableSubmit) return;

      // Workaround for terminals without Shift+Enter support:
      // If char before cursor is \, delete it and insert newline instead of submitting.
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      if (this.state.cursorCol > 0 && currentLine[this.state.cursorCol - 1] === "\\") {
        this.handleBackspace();
        this.addNewLine();
        return;
      }

      this.submitValue();
      return;
    }

    // Arrow key navigation (with history support)
    if (kb.matches(data, "tui.editor.cursorUp")) {
      if (
        this.isOnFirstVisualLine() &&
        (this.isEditorEmpty() || this.historyIndex > -1 || this.state.cursorCol === 0)
      ) {
        this.navigateHistory(-1);
      } else if (this.isOnFirstVisualLine()) {
        // Already at top - jump to start of line
        this.moveToLineStart();
      } else {
        this.moveCursor(-1, 0);
      }
      return;
    }
    if (kb.matches(data, "tui.editor.cursorDown")) {
      if (this.historyIndex > -1 && this.isOnLastVisualLine()) {
        this.navigateHistory(1);
      } else if (this.isOnLastVisualLine()) {
        // Already at bottom - jump to end of line
        this.moveToLineEnd();
      } else {
        this.moveCursor(1, 0);
      }
      return;
    }
    if (kb.matches(data, "tui.editor.cursorRight")) {
      this.moveCursor(0, 1);
      return;
    }
    if (kb.matches(data, "tui.editor.cursorLeft")) {
      this.moveCursor(0, -1);
      return;
    }

    // Page up/down - scroll by page and move cursor
    if (kb.matches(data, "tui.editor.pageUp")) {
      this.pageScroll(-1);
      return;
    }
    if (kb.matches(data, "tui.editor.pageDown")) {
      this.pageScroll(1);
      return;
    }

    // Character jump mode triggers
    if (kb.matches(data, "tui.editor.jumpForward")) {
      this.jumpMode = "forward";
      return;
    }
    if (kb.matches(data, "tui.editor.jumpBackward")) {
      this.jumpMode = "backward";
      return;
    }

    // Shift+Space - insert regular space
    if (matchesKey(data, "shift+space")) {
      this.insertCharacter(" ");
      return;
    }

    const printable = decodePrintableKey(data);
    if (printable !== undefined) {
      this.insertCharacter(printable);
      return;
    }

    // Regular characters
    if (data.charCodeAt(0) >= 32) {
      this.insertCharacter(data);
    }
  }

  private handleTypedInput(event: TuiInputEvent): void {
    if (event.type === "key") this.handleInput(event.data);
  }

  private acceptAutocomplete(mode: "tab" | "confirm"): void {
    const selected = this.autocompleteList?.getSelectedItem() as
      | AutocompleteItem
      | null
      | undefined;
    if (
      selected === undefined ||
      selected === null ||
      this.autocompleteProvider === undefined ||
      isAutocompleteItemDisabled(selected)
    )
      return;
    this.pushUndoSnapshot();
    this.lastAction = null;
    const result = this.autocompleteProvider.applyCompletion(
      this.state.lines,
      this.state.cursorLine,
      this.state.cursorCol,
      selected,
      this.autocompletePrefix,
    );
    this.state.lines = result.lines;
    this.markTextChanged();
    this.state.cursorLine = result.cursorLine;
    this.setCursorCol(result.cursorCol);

    if (mode === "confirm") {
      const acceptedCommand =
        selected.candidate?.kind === "command" || selected.candidate?.kind === "extension"
          ? `/${selected.candidate.invocationText}`
          : selected.candidate?.kind === "shell"
            ? selected.candidate.invocationText
            : undefined;
      if (acceptedCommand !== undefined) {
        this.cancelAutocomplete();
        this.submitAcceptedCommand(acceptedCommand);
        return;
      }
    }

    this.cancelAutocomplete();
    this.onChange?.(this.getText());
  }

  private layoutText(contentWidth: number): LayoutLine[] {
    const cached = this.layoutCache;
    if (
      cached?.width === contentWidth &&
      cached.revision === this.textRevision &&
      cached.cursorLine === this.state.cursorLine &&
      cached.cursorCol === this.state.cursorCol
    ) {
      return cached.lines;
    }

    const layoutLines: LayoutLine[] = [];

    if (
      this.state.lines.length === 0 ||
      (this.state.lines.length === 1 && this.state.lines[0] === "")
    ) {
      // Empty editor
      layoutLines.push({
        text: "",
        hasCursor: true,
        cursorPos: 0,
      });
      this.layoutCache = {
        width: contentWidth,
        revision: this.textRevision,
        cursorLine: this.state.cursorLine,
        cursorCol: this.state.cursorCol,
        lines: layoutLines,
      };
      return layoutLines;
    }

    // Process each logical line
    for (let i = 0; i < this.state.lines.length; i++) {
      const line = this.state.lines[i] || "";
      const isCurrentLine = i === this.state.cursorLine;
      const lineVisibleWidth = visibleWidth(line);

      if (lineVisibleWidth <= contentWidth) {
        // Line fits in one layout line
        if (isCurrentLine) {
          layoutLines.push({
            text: line,
            hasCursor: true,
            cursorPos: this.state.cursorCol,
          });
        } else {
          layoutLines.push({
            text: line,
            hasCursor: false,
          });
        }
      } else {
        // Line needs wrapping - use word-aware wrapping
        const chunks = wordWrapLine(line, contentWidth, [...this.segment(line, "grapheme")]);

        for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex++) {
          const chunk = chunks[chunkIndex];
          if (!chunk) continue;

          const cursorPos = this.state.cursorCol;
          const isLastChunk = chunkIndex === chunks.length - 1;

          // Determine if cursor is in this chunk
          // For word-wrapped chunks, we need to handle the case where
          // cursor might be in trimmed whitespace at end of chunk
          let hasCursorInChunk = false;
          let adjustedCursorPos = 0;

          if (isCurrentLine) {
            if (isLastChunk) {
              // Last chunk: cursor belongs here if >= startIndex
              hasCursorInChunk = cursorPos >= chunk.startIndex;
              adjustedCursorPos = cursorPos - chunk.startIndex;
            } else {
              // Non-last chunk: cursor belongs here if in range [startIndex, endIndex)
              // But we need to handle the visual position in the trimmed text
              hasCursorInChunk = cursorPos >= chunk.startIndex && cursorPos < chunk.endIndex;
              if (hasCursorInChunk) {
                adjustedCursorPos = cursorPos - chunk.startIndex;
                // Clamp to text length (in case cursor was in trimmed whitespace)
                if (adjustedCursorPos > chunk.text.length) {
                  adjustedCursorPos = chunk.text.length;
                }
              }
            }
          }

          if (hasCursorInChunk) {
            layoutLines.push({
              text: chunk.text,
              hasCursor: true,
              cursorPos: adjustedCursorPos,
            });
          } else {
            layoutLines.push({
              text: chunk.text,
              hasCursor: false,
            });
          }
        }
      }
    }

    this.layoutCache = {
      width: contentWidth,
      revision: this.textRevision,
      cursorLine: this.state.cursorLine,
      cursorCol: this.state.cursorCol,
      lines: layoutLines,
    };
    return layoutLines;
  }

  getText(): string {
    return this.state.lines.join("\n");
  }

  private expandPasteMarkers(text: string): string {
    let result = text;
    for (const [pasteId, pasteContent] of this.pastes) {
      const markerRegex = new RegExp(`\\[paste #${pasteId}( (\\+\\d+ lines|\\d+ chars))?\\]`, "g");
      result = result.replace(markerRegex, () => pasteContent);
    }
    return result;
  }

  /**
   * Get text with paste markers expanded to their actual content.
   * Use this when you need the full content (e.g., for external editor).
   */
  getExpandedText(): string {
    return this.expandPasteMarkers(this.state.lines.join("\n"));
  }

  captureDraftSnapshot(): EditorDraftSnapshot {
    return Object.freeze({
      text: this.getText(),
      expandedText: this.getExpandedText(),
      cursor: Object.freeze({ line: this.state.cursorLine, col: this.state.cursorCol }),
      pasteReferences: Object.freeze(
        [...this.pastes.entries()].map(([id, content]) => Object.freeze({ id, content })),
      ),
    });
  }

  restoreDraftSnapshot(snapshot: EditorDraftSnapshot): void {
    if (this.isDisposed) return;
    this.cancelAutocomplete();
    this.lastAction = null;
    this.exitHistoryBrowsing();
    const text = this.normalizeText(snapshot.text);
    const lines = text.split("\n");
    const pastes = new Map<number, string>();
    for (const reference of snapshot.pasteReferences) {
      if (Number.isInteger(reference.id) && reference.id > 0 && !pastes.has(reference.id)) {
        pastes.set(reference.id, reference.content);
      }
    }
    const cursorLine = Math.max(0, Math.min(snapshot.cursor.line, lines.length - 1));
    const cursorCol = Math.max(0, Math.min(snapshot.cursor.col, lines[cursorLine]?.length ?? 0));
    this.state = { lines, cursorLine, cursorCol };
    this.markTextChanged();
    this.pastes = pastes;
    this.pasteCounter = Math.max(0, ...pastes.keys());
    this.scrollOffset = 0;
    if (this.onChange) this.onChange(this.getText());
  }

  getLines(): string[] {
    return [...this.state.lines];
  }

  getCursor(): { line: number; col: number } {
    return { line: this.state.cursorLine, col: this.state.cursorCol };
  }

  setText(text: string): void {
    this.cancelAutocomplete();
    this.lastAction = null;
    this.exitHistoryBrowsing();
    const normalized = this.normalizeText(text);
    // Push undo snapshot if content differs (makes programmatic changes undoable)
    if (this.getText() !== normalized) {
      this.pushUndoSnapshot();
    }
    this.pastes.clear();
    this.pasteCounter = 0;
    this.setTextInternal(normalized);
  }

  /**
   * Insert text at the current cursor position.
   * Used for programmatic insertion (e.g., clipboard image markers).
   * This is atomic for undo - single undo restores entire pre-insert state.
   */
  insertTextAtCursor(text: string): void {
    if (!text) return;
    this.cancelAutocomplete();
    this.pushUndoSnapshot();
    this.lastAction = null;
    this.exitHistoryBrowsing();
    this.insertTextAtCursorInternal(text);
  }

  /**
   * Normalize text for editor storage:
   * - Normalize line endings (\r\n and \r -> \n)
   * - Expand tabs to 4 spaces
   */
  private normalizeText(text: string): string {
    return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\t/g, "    ");
  }

  /**
   * Internal text insertion at cursor. Handles single and multi-line text.
   * Does not push undo snapshots or trigger autocomplete - caller is responsible.
   * Normalizes line endings and calls onChange once at the end.
   */
  private insertTextAtCursorInternal(text: string): void {
    if (!text) return;

    this.markTextChanged();
    // Normalize line endings and tabs
    const normalized = this.normalizeText(text);
    const insertedLines = normalized.split("\n");

    const currentLine = this.state.lines[this.state.cursorLine] || "";
    const beforeCursor = currentLine.slice(0, this.state.cursorCol);
    const afterCursor = currentLine.slice(this.state.cursorCol);

    if (insertedLines.length === 1) {
      // Single line - insert at cursor position
      this.state.lines[this.state.cursorLine] = beforeCursor + normalized + afterCursor;
      this.setCursorCol(this.state.cursorCol + normalized.length);
    } else {
      // Multi-line insertion
      this.state.lines = [
        // All lines before current line
        ...this.state.lines.slice(0, this.state.cursorLine),

        // The first inserted line merged with text before cursor
        beforeCursor + insertedLines[0],

        // All middle inserted lines
        ...insertedLines.slice(1, -1),

        // The last inserted line with text after cursor
        insertedLines[insertedLines.length - 1] + afterCursor,

        // All lines after current line
        ...this.state.lines.slice(this.state.cursorLine + 1),
      ];

      this.state.cursorLine += insertedLines.length - 1;
      this.setCursorCol((insertedLines[insertedLines.length - 1] || "").length);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private insertCharacter(char: string): void {
    this.exitHistoryBrowsing();

    // Undo coalescing (fish-style):
    // - Consecutive word chars coalesce into one undo unit
    // - Space captures state before itself (so undo removes space+following word together)
    // - Each space is separately undoable
    if (isWhitespaceChar(char) || this.lastAction !== "type-word") {
      this.pushUndoSnapshot();
    }
    this.lastAction = "type-word";

    const line = this.state.lines[this.state.cursorLine] || "";

    const before = line.slice(0, this.state.cursorCol);
    const after = line.slice(this.state.cursorCol);

    this.markTextChanged();
    this.state.lines[this.state.cursorLine] = before + char + after;
    this.setCursorCol(this.state.cursorCol + char.length);

    if (this.onChange) {
      this.onChange(this.getText());
    }

    // Check if we should trigger or update autocomplete
    if (!this.autocompleteState) {
      // Auto-trigger for "/" at the start of a line (slash commands)
      if (char === "/" && this.isAtStartOfMessage()) {
        this.tryTriggerAutocomplete();
      }
      // Auto-trigger for symbol-based completion like @, #, or provider triggers at token boundaries
      else if (this.autocompleteTriggerCharacters.includes(char)) {
        const currentLine = this.state.lines[this.state.cursorLine] || "";
        const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
        const charBeforeSymbol = textBeforeCursor[textBeforeCursor.length - 2];
        if (
          textBeforeCursor.length === 1 ||
          charBeforeSymbol === " " ||
          charBeforeSymbol === "\t" ||
          (char === "!" && textBeforeCursor.trimStart().startsWith("!!"))
        ) {
          this.tryTriggerAutocomplete();
        }
      }
      // Also auto-trigger when typing letters in a slash command or symbol completion context
      else if (/[a-zA-Z0-9.\-_]/.test(char)) {
        const currentLine = this.state.lines[this.state.cursorLine] || "";
        const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
        // Check if we're in a command palette (with or without arguments)
        if (this.isInCommandPaletteContext(textBeforeCursor)) {
          this.tryTriggerAutocomplete();
        }
        // Check if we're in a symbol-based completion context like @, #, or provider triggers
        else if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
          this.tryTriggerAutocomplete();
        }
      }
    } else {
      this.updateAutocomplete();
    }
  }

  private handlePaste(pastedText: string): void {
    this.cancelAutocomplete();
    this.exitHistoryBrowsing();
    this.lastAction = null;

    this.pushUndoSnapshot();

    // Some terminals (e.g. tmux popups with extended-keys-format=csi-u) re-encode
    // control bytes inside bracketed paste as CSI-u Ctrl+<letter> sequences
    // (ESC [ <codepoint> ; 5 u). Decode those back to their literal byte so the
    // per-char filter below preserves newlines instead of stripping ESC and
    // leaking the printable tail (e.g. "[106;5u") into the editor.
    const decodedText = pastedText.replace(CSI_U_CTRL_PASTE_PATTERN, (match, code) => {
      const cp = Number(code);
      if (cp >= 97 && cp <= 122) return String.fromCharCode(cp - 96);
      if (cp >= 65 && cp <= 90) return String.fromCharCode(cp - 64);
      return match;
    });

    const sanitized = sanitizePastedText(decodedText);
    let filteredText = sanitized.text;
    let pastedLineCount = sanitized.lineCount;

    // If pasting a file path (starts with /, ~, or .) and the character before
    // the cursor is a word character, prepend a space for better readability
    if (/^[/~.]/.test(filteredText)) {
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const charBeforeCursor =
        this.state.cursorCol > 0 ? currentLine[this.state.cursorCol - 1] : "";
      if (charBeforeCursor && /\w/.test(charBeforeCursor)) {
        filteredText = ` ${filteredText}`;
      }
    }

    // Check if this is a large paste (> 10 lines or > 1000 characters)
    const totalChars = filteredText.length;
    if (pastedLineCount > 10 || totalChars > 1000) {
      // Store the paste and insert a marker
      this.pasteCounter++;
      const pasteId = this.pasteCounter;
      this.pastes.set(pasteId, filteredText);

      // Insert marker like "[paste #1 +123 lines]" or "[paste #1 1234 chars]"
      const marker =
        pastedLineCount > 10
          ? `[paste #${pasteId} +${pastedLineCount} lines]`
          : `[paste #${pasteId} ${totalChars} chars]`;
      this.insertTextAtCursorInternal(marker);
      return;
    }

    if (pastedLineCount === 1) {
      // Single line - insert atomically (do not trigger autocomplete during paste)
      this.insertTextAtCursorInternal(filteredText);
      return;
    }

    // Multi-line paste - use direct state manipulation
    this.insertTextAtCursorInternal(filteredText);
  }

  private addNewLine(): void {
    this.cancelAutocomplete();
    this.exitHistoryBrowsing();
    this.lastAction = null;

    this.pushUndoSnapshot();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    const before = currentLine.slice(0, this.state.cursorCol);
    const after = currentLine.slice(this.state.cursorCol);

    this.markTextChanged();
    // Split current line
    this.state.lines[this.state.cursorLine] = before;
    this.state.lines.splice(this.state.cursorLine + 1, 0, after);

    // Move cursor to start of new line
    this.state.cursorLine++;
    this.setCursorCol(0);

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private shouldSubmitOnBackslashEnter(
    data: string,
    kb: ReturnType<typeof getKeybindings>,
  ): boolean {
    if (this.disableSubmit) return false;
    if (!matchesKey(data, "enter")) return false;
    const submitKeys = kb.getKeys("tui.input.submit");
    const hasShiftEnter = submitKeys.includes("shift+enter") || submitKeys.includes("shift+return");
    if (!hasShiftEnter) return false;

    const currentLine = this.state.lines[this.state.cursorLine] || "";
    return this.state.cursorCol > 0 && currentLine[this.state.cursorCol - 1] === "\\";
  }

  private submitValue(): void {
    this.cancelAutocomplete();
    const result = this.expandPasteMarkers(this.state.lines.join("\n")).trim();
    this.submitAcceptedCommand(result);
  }

  private submitAcceptedCommand(value: string): void {
    if (this.isDisposed) return;

    this.state = { lines: [""], cursorLine: 0, cursorCol: 0 };
    this.markTextChanged();
    this.pastes.clear();
    this.pasteCounter = 0;
    this.exitHistoryBrowsing();
    this.scrollOffset = 0;
    this.undoStack.clear();
    this.redoStack.clear();
    this.lastAction = null;

    if (this.onChange) this.onChange("");
    if (this.onSubmit) this.onSubmit(value);
  }

  private handleBackspace(): void {
    this.exitHistoryBrowsing();
    this.lastAction = null;
    this.markTextChanged();

    if (this.state.cursorCol > 0) {
      this.pushUndoSnapshot();

      // Delete grapheme before cursor (handles emojis, combining characters, etc.)
      let line = this.state.lines[this.state.cursorLine] || "";
      const beforeCursor = line.slice(0, this.state.cursorCol);

      // Find the last grapheme in the text before cursor
      const lastGrapheme = lastSegment(this.segment(beforeCursor, "grapheme"));
      const graphemeLength = lastGrapheme ? lastGrapheme.segment.length : 1;
      const isPastedSegmented = lastGrapheme
        ? PASTE_MARKER_SINGLE.exec(lastGrapheme.segment)
        : null;

      if (isPastedSegmented) {
        // This contains the id part e.g 4 from [paste #4 +123 lines]
        const targetId = Number(isPastedSegmented[1]);
        this.pastes.delete(targetId);
        this.pasteCounter--;

        // Shift registry entries down in ascending id order, independent
        // of marker order in the text ([paste #3] becomes [paste #2] when
        // [paste #1] is removed).
        const higherIds = [...this.pastes.keys()]
          .filter((id) => id > targetId)
          .toSorted((a, b) => a - b);
        for (const id of higherIds) {
          const paste = this.pastes.get(id);
          if (paste === undefined) continue;
          this.pastes.set(id - 1, paste);
          this.pastes.delete(id);
        }

        // Renumber markers with ids greater than the removed one.
        this.state.lines = this.state.lines.map((text) =>
          text.replace(PASTE_MARKER_REGEX, (fullMatch, idGroup, suffixGroup) => {
            const x = Number(idGroup);
            if (x <= targetId) return fullMatch;
            return `[paste #${x - 1}${suffixGroup}]`;
          }),
        );
      }

      line = this.state.lines[this.state.cursorLine] || "";

      const before = line.slice(0, this.state.cursorCol - graphemeLength);
      const after = line.slice(this.state.cursorCol);

      this.state.lines[this.state.cursorLine] = before + after;
      this.setCursorCol(this.state.cursorCol - graphemeLength);
    } else if (this.state.cursorLine > 0) {
      this.pushUndoSnapshot();

      // Merge with previous line
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const previousLine = this.state.lines[this.state.cursorLine - 1] || "";

      this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
      this.state.lines.splice(this.state.cursorLine, 1);

      this.state.cursorLine--;
      this.setCursorCol(previousLine.length);
    }

    this.markTextChanged();
    if (this.onChange) {
      this.onChange(this.getText());
    }

    // Update or re-trigger autocomplete after backspace
    if (this.autocompleteState) {
      this.updateAutocomplete();
    } else {
      // If autocomplete was cancelled (no matches), re-trigger if we're in a completable context
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
      // Command palette context
      if (this.isInCommandPaletteContext(textBeforeCursor)) {
        this.tryTriggerAutocomplete();
      }
      // Symbol-based completion context like @, #, or provider triggers
      else if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
        this.tryTriggerAutocomplete();
      }
    }
  }

  /**
   * Set cursor column and clear preferredVisualCol.
   * Use this for all non-vertical cursor movements to reset sticky column behavior.
   */
  private setCursorCol(col: number): void {
    this.state.cursorCol = col;
    this.preferredVisualCol = null;
    this.snappedFromCursorCol = null;
  }

  /**
   * Move cursor to a target visual line, applying sticky column logic.
   * Shared by moveCursor() and pageScroll().
   */
  private moveToVisualLine(
    visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
    currentVisualLine: number,
    targetVisualLine: number,
  ): void {
    const currentVL = visualLines[currentVisualLine];
    const targetVL = visualLines[targetVisualLine];
    if (!(currentVL && targetVL)) return;

    // When the cursor was snapped to a segment start, resolve the pre-snap
    // position against the VL it belongs to. This gives the correct visual
    // column even after a resize reshuffles VLs.
    let currentVisualCol: number;
    if (this.snappedFromCursorCol !== null) {
      const vlIndex = this.findVisualLineAt(
        visualLines,
        currentVL.logicalLine,
        this.snappedFromCursorCol,
      );
      currentVisualCol = this.snappedFromCursorCol - visualLines[vlIndex].startCol;
    } else {
      currentVisualCol = this.state.cursorCol - currentVL.startCol;
    }

    // For non-last segments, clamp to length-1 to stay within the segment
    const isLastSourceSegment =
      currentVisualLine === visualLines.length - 1 ||
      visualLines[currentVisualLine + 1]?.logicalLine !== currentVL.logicalLine;
    const sourceMaxVisualCol = isLastSourceSegment
      ? currentVL.length
      : Math.max(0, currentVL.length - 1);

    const isLastTargetSegment =
      targetVisualLine === visualLines.length - 1 ||
      visualLines[targetVisualLine + 1]?.logicalLine !== targetVL.logicalLine;
    const targetMaxVisualCol = isLastTargetSegment
      ? targetVL.length
      : Math.max(0, targetVL.length - 1);

    const moveToVisualCol = this.computeVerticalMoveColumn(
      currentVisualCol,
      sourceMaxVisualCol,
      targetMaxVisualCol,
    );

    // Set cursor position
    this.state.cursorLine = targetVL.logicalLine;
    const targetCol = targetVL.startCol + moveToVisualCol;
    const logicalLine = this.state.lines[targetVL.logicalLine] || "";
    this.state.cursorCol = Math.min(targetCol, logicalLine.length);

    // Snap cursor to atomic segment boundary (e.g. paste markers)
    // so the cursor never lands in the middle of a multi-grapheme unit.
    // Single-grapheme segments don't need snapping.
    const segments = [...this.segment(logicalLine, "grapheme")];
    for (const seg of segments) {
      if (seg.index > this.state.cursorCol) break;
      if (seg.segment.length <= 1) continue;
      if (this.state.cursorCol < seg.index + seg.segment.length) {
        const isContinuation = seg.index < targetVL.startCol;
        const isMovingDown = targetVisualLine > currentVisualLine;

        if (isContinuation && isMovingDown) {
          // The segment started on a previous visual line, and we
          // already visited it on the way down. Skip all remaining
          // continuation VLs and land on the first VL past it.
          const segEnd = seg.index + seg.segment.length;
          let next = targetVisualLine + 1;
          while (
            next < visualLines.length &&
            visualLines[next].logicalLine === targetVL.logicalLine &&
            visualLines[next].startCol < segEnd
          ) {
            next++;
          }
          if (next < visualLines.length) {
            this.moveToVisualLine(visualLines, currentVisualLine, next);
            return;
          }
        }

        // Snap to the start of the segment so it gets highlighted.
        // Store the pre-snap position so the next vertical move can
        // resolve it to the correct visual column.
        this.snappedFromCursorCol = this.state.cursorCol;
        this.state.cursorCol = seg.index;
        return;
      }
    }

    // No snap occurred – we moved out of the atomic segment.
    this.snappedFromCursorCol = null;
  }

  /**
   * Compute the target visual column for vertical cursor movement.
   * Implements the sticky column decision table:
   *
   * | P | S | T | U | Scenario                                             | Set Preferred | Move To     |
   * |---|---|---|---| ---------------------------------------------------- |---------------|-------------|
   * | 0 | * | 0 | - | Start nav, target fits                               | null          | current     |
   * | 0 | * | 1 | - | Start nav, target shorter                            | current       | target end  |
   * | 1 | 0 | 0 | 0 | Clamped, target fits preferred                       | null          | preferred   |
   * | 1 | 0 | 0 | 1 | Clamped, target longer but still can't fit preferred | keep          | target end  |
   * | 1 | 0 | 1 | - | Clamped, target even shorter                         | keep          | target end  |
   * | 1 | 1 | 0 | - | Rewrapped, target fits current                       | null          | current     |
   * | 1 | 1 | 1 | - | Rewrapped, target shorter than current               | current       | target end  |
   *
   * Where:
   * - P = preferred col is set
   * - S = cursor in middle of source line (not clamped to end)
   * - T = target line shorter than current visual col
   * - U = target line shorter than preferred col
   */
  private computeVerticalMoveColumn(
    currentVisualCol: number,
    sourceMaxVisualCol: number,
    targetMaxVisualCol: number,
  ): number {
    const hasPreferred = this.preferredVisualCol !== null; // P
    const cursorInMiddle = currentVisualCol < sourceMaxVisualCol; // S
    const targetTooShort = targetMaxVisualCol < currentVisualCol; // T

    if (!hasPreferred || cursorInMiddle) {
      if (targetTooShort) {
        // Cases 2 and 7
        this.preferredVisualCol = currentVisualCol;
        return targetMaxVisualCol;
      }

      // Cases 1 and 6
      this.preferredVisualCol = null;
      return currentVisualCol;
    }

    const preferredCol = this.preferredVisualCol;
    const targetCantFitPreferred = preferredCol !== null && targetMaxVisualCol < preferredCol; // U
    if (targetTooShort || targetCantFitPreferred) {
      // Cases 4 and 5
      return targetMaxVisualCol;
    }

    // Case 3
    const result = preferredCol ?? targetMaxVisualCol;
    this.preferredVisualCol = null;
    return result;
  }

  private moveToLineStart(): void {
    this.lastAction = null;
    this.setCursorCol(0);
  }

  private moveToLineEnd(): void {
    this.lastAction = null;
    const currentLine = this.state.lines[this.state.cursorLine] || "";
    this.setCursorCol(currentLine.length);
  }

  private deleteToStartOfLine(): void {
    this.exitHistoryBrowsing();
    this.markTextChanged();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    if (this.state.cursorCol > 0) {
      this.pushUndoSnapshot();

      // Calculate text to be deleted and save to kill ring (backward deletion = prepend)
      const deletedText = currentLine.slice(0, this.state.cursorCol);
      this.killRing.push(deletedText, { prepend: true, accumulate: this.lastAction === "kill" });
      this.lastAction = "kill";

      // Delete from start of line up to cursor
      this.state.lines[this.state.cursorLine] = currentLine.slice(this.state.cursorCol);
      this.setCursorCol(0);
    } else if (this.state.cursorLine > 0) {
      this.pushUndoSnapshot();

      // At start of line - merge with previous line, treating newline as deleted text
      this.killRing.push("\n", { prepend: true, accumulate: this.lastAction === "kill" });
      this.lastAction = "kill";

      const previousLine = this.state.lines[this.state.cursorLine - 1] || "";
      this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
      this.state.lines.splice(this.state.cursorLine, 1);
      this.state.cursorLine--;
      this.setCursorCol(previousLine.length);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private deleteToEndOfLine(): void {
    this.exitHistoryBrowsing();
    this.markTextChanged();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    if (this.state.cursorCol < currentLine.length) {
      this.pushUndoSnapshot();

      // Calculate text to be deleted and save to kill ring (forward deletion = append)
      const deletedText = currentLine.slice(this.state.cursorCol);
      this.killRing.push(deletedText, { prepend: false, accumulate: this.lastAction === "kill" });
      this.lastAction = "kill";

      // Delete from cursor to end of line
      this.state.lines[this.state.cursorLine] = currentLine.slice(0, this.state.cursorCol);
    } else if (this.state.cursorLine < this.state.lines.length - 1) {
      this.pushUndoSnapshot();

      // At end of line - merge with next line, treating newline as deleted text
      this.killRing.push("\n", { prepend: false, accumulate: this.lastAction === "kill" });
      this.lastAction = "kill";

      const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
      this.state.lines[this.state.cursorLine] = currentLine + nextLine;
      this.state.lines.splice(this.state.cursorLine + 1, 1);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private deleteWordBackwards(): void {
    this.exitHistoryBrowsing();
    this.markTextChanged();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    // If at start of line, behave like backspace at column 0 (merge with previous line)
    if (this.state.cursorCol === 0) {
      if (this.state.cursorLine > 0) {
        this.pushUndoSnapshot();

        // Treat newline as deleted text (backward deletion = prepend)
        this.killRing.push("\n", { prepend: true, accumulate: this.lastAction === "kill" });
        this.lastAction = "kill";

        const previousLine = this.state.lines[this.state.cursorLine - 1] || "";
        this.state.lines[this.state.cursorLine - 1] = previousLine + currentLine;
        this.state.lines.splice(this.state.cursorLine, 1);
        this.state.cursorLine--;
        this.setCursorCol(previousLine.length);
      }
    } else {
      this.pushUndoSnapshot();

      // Save lastAction before cursor movement (moveWordBackwards resets it)
      const wasKill = this.lastAction === "kill";

      const oldCursorCol = this.state.cursorCol;
      this.moveWordBackwards();
      const deleteFrom = this.state.cursorCol;
      this.setCursorCol(oldCursorCol);

      const deletedText = currentLine.slice(deleteFrom, this.state.cursorCol);
      this.killRing.push(deletedText, { prepend: true, accumulate: wasKill });
      this.lastAction = "kill";

      this.state.lines[this.state.cursorLine] =
        currentLine.slice(0, deleteFrom) + currentLine.slice(this.state.cursorCol);
      this.setCursorCol(deleteFrom);
    }

    this.markTextChanged();
    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private deleteWordForward(): void {
    this.exitHistoryBrowsing();
    this.markTextChanged();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    // If at end of line, merge with next line (delete the newline)
    if (this.state.cursorCol >= currentLine.length) {
      if (this.state.cursorLine < this.state.lines.length - 1) {
        this.pushUndoSnapshot();

        // Treat newline as deleted text (forward deletion = append)
        this.killRing.push("\n", { prepend: false, accumulate: this.lastAction === "kill" });
        this.lastAction = "kill";

        const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
        this.state.lines[this.state.cursorLine] = currentLine + nextLine;
        this.state.lines.splice(this.state.cursorLine + 1, 1);
      }
    } else {
      this.pushUndoSnapshot();

      // Save lastAction before cursor movement (moveWordForwards resets it)
      const wasKill = this.lastAction === "kill";

      const oldCursorCol = this.state.cursorCol;
      this.moveWordForwards();
      const deleteTo = this.state.cursorCol;
      this.setCursorCol(oldCursorCol);

      const deletedText = currentLine.slice(this.state.cursorCol, deleteTo);
      this.killRing.push(deletedText, { prepend: false, accumulate: wasKill });
      this.lastAction = "kill";

      this.state.lines[this.state.cursorLine] =
        currentLine.slice(0, this.state.cursorCol) + currentLine.slice(deleteTo);
    }

    this.markTextChanged();
    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private handleForwardDelete(): void {
    this.exitHistoryBrowsing();
    this.lastAction = null;
    this.markTextChanged();

    const currentLine = this.state.lines[this.state.cursorLine] || "";

    if (this.state.cursorCol < currentLine.length) {
      this.pushUndoSnapshot();

      // Delete grapheme at cursor position (handles emojis, combining characters, etc.)
      const afterCursor = currentLine.slice(this.state.cursorCol);

      // Find the first grapheme at cursor
      const firstGrapheme = firstSegment(this.segment(afterCursor, "grapheme"));
      const graphemeLength = firstGrapheme ? firstGrapheme.segment.length : 1;

      const before = currentLine.slice(0, this.state.cursorCol);
      const after = currentLine.slice(this.state.cursorCol + graphemeLength);
      this.state.lines[this.state.cursorLine] = before + after;
    } else if (this.state.cursorLine < this.state.lines.length - 1) {
      this.pushUndoSnapshot();

      // At end of line - merge with next line
      const nextLine = this.state.lines[this.state.cursorLine + 1] || "";
      this.state.lines[this.state.cursorLine] = currentLine + nextLine;
      this.state.lines.splice(this.state.cursorLine + 1, 1);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }

    // Update or re-trigger autocomplete after forward delete
    if (this.autocompleteState) {
      this.updateAutocomplete();
    } else {
      const activeLine = this.state.lines[this.state.cursorLine] || "";
      const textBeforeCursor = activeLine.slice(0, this.state.cursorCol);
      // Command palette context
      if (this.isInCommandPaletteContext(textBeforeCursor)) {
        this.tryTriggerAutocomplete();
      }
      // Symbol-based completion context like @, #, or provider triggers
      else if (this.autocompleteTriggerPattern.test(textBeforeCursor)) {
        this.tryTriggerAutocomplete();
      }
    }
  }

  /**
   * Build a mapping from visual lines to logical positions.
   * Returns an array where each element represents a visual line with:
   * - logicalLine: index into this.state.lines
   * - startCol: starting column in the logical line
   * - length: length of this visual line segment
   */
  private buildVisualLineMap(
    width: number,
  ): Array<{ logicalLine: number; startCol: number; length: number }> {
    const cached = this.visualLineMapCache;
    if (cached?.width === width && cached.revision === this.textRevision) {
      return cached.lines;
    }

    const visualLines: Array<{ logicalLine: number; startCol: number; length: number }> = [];

    for (let i = 0; i < this.state.lines.length; i++) {
      const line = this.state.lines[i] || "";
      const lineVisWidth = visibleWidth(line);
      if (line.length === 0) {
        // Empty line still takes one visual line
        visualLines.push({ logicalLine: i, startCol: 0, length: 0 });
      } else if (lineVisWidth <= width) {
        visualLines.push({ logicalLine: i, startCol: 0, length: line.length });
      } else {
        // Line needs wrapping - use word-aware wrapping
        const chunks = wordWrapLine(line, width, [...this.segment(line, "grapheme")]);
        for (const chunk of chunks) {
          visualLines.push({
            logicalLine: i,
            startCol: chunk.startIndex,
            length: chunk.endIndex - chunk.startIndex,
          });
        }
      }
    }

    this.visualLineMapCache = { width, revision: this.textRevision, lines: visualLines };
    return visualLines;
  }

  /**
   * Find the visual line index that contains the given logical position.
   */
  private findVisualLineAt(
    visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
    line: number,
    col: number,
  ): number {
    for (let i = 0; i < visualLines.length; i++) {
      const vl = visualLines[i];
      if (!vl || vl.logicalLine !== line) continue;
      const offset = col - vl.startCol;
      // Cursor is in this segment if it's within range. For the last
      // segment of a logical line, cursor can be at length (end position)
      const isLastSegmentOfLine =
        i === visualLines.length - 1 || visualLines[i + 1]?.logicalLine !== vl.logicalLine;
      if (offset >= 0 && (offset < vl.length || (isLastSegmentOfLine && offset === vl.length))) {
        return i;
      }
    }
    return visualLines.length - 1;
  }

  /**
   * Find the visual line index for the current cursor position.
   */
  private findCurrentVisualLine(
    visualLines: Array<{ logicalLine: number; startCol: number; length: number }>,
  ): number {
    return this.findVisualLineAt(visualLines, this.state.cursorLine, this.state.cursorCol);
  }

  private moveCursor(deltaLine: number, deltaCol: number): void {
    this.lastAction = null;
    const visualLines = this.buildVisualLineMap(this.lastWidth);
    const currentVisualLine = this.findCurrentVisualLine(visualLines);

    if (deltaLine !== 0) {
      const targetVisualLine = currentVisualLine + deltaLine;

      if (targetVisualLine >= 0 && targetVisualLine < visualLines.length) {
        this.moveToVisualLine(visualLines, currentVisualLine, targetVisualLine);
      }
    }

    if (deltaCol !== 0) {
      const currentLine = this.state.lines[this.state.cursorLine] || "";

      if (deltaCol > 0) {
        // Moving right - move by one grapheme (handles emojis, combining characters, etc.)
        if (this.state.cursorCol < currentLine.length) {
          const afterCursor = currentLine.slice(this.state.cursorCol);
          const firstGrapheme = firstSegment(this.segment(afterCursor, "grapheme"));
          this.setCursorCol(
            this.state.cursorCol + (firstGrapheme ? firstGrapheme.segment.length : 1),
          );
        } else if (this.state.cursorLine < this.state.lines.length - 1) {
          // Wrap to start of next logical line
          this.state.cursorLine++;
          this.setCursorCol(0);
        } else {
          // At end of last line - can't move, but set preferredVisualCol for up/down navigation
          const currentVL = visualLines[currentVisualLine];
          if (currentVL) {
            this.preferredVisualCol = this.state.cursorCol - currentVL.startCol;
          }
        }
      } else {
        // Moving left - move by one grapheme (handles emojis, combining characters, etc.)
        if (this.state.cursorCol > 0) {
          const beforeCursor = currentLine.slice(0, this.state.cursorCol);
          const lastGrapheme = lastSegment(this.segment(beforeCursor, "grapheme"));
          this.setCursorCol(
            this.state.cursorCol - (lastGrapheme ? lastGrapheme.segment.length : 1),
          );
        } else if (this.state.cursorLine > 0) {
          // Wrap to end of previous logical line
          this.state.cursorLine--;
          const prevLine = this.state.lines[this.state.cursorLine] || "";
          this.setCursorCol(prevLine.length);
        }
      }
    }

    // Keep an open autocomplete picker in sync with the new cursor
    // position: cursor movement changes the text before the cursor, so a
    // picker computed for the old position is stale. Re-query so it
    // refreshes or closes when the new position yields no suggestions. This
    // mirrors insertCharacter()/handleBackspace(). Without this, arrowing
    // left from `/cmd ` back into the command name leaves the argument
    // picker showing against a `/cmd` prefix (and a Tab there would
    // concatenate the stale suggestion onto the partial command name).
    if (this.autocompleteState) {
      this.updateAutocomplete();
    }
  }

  /**
   * Scroll by a page (direction: -1 for up, 1 for down).
   * Moves cursor by the page size while keeping it in bounds.
   */
  private pageScroll(direction: -1 | 1): void {
    this.lastAction = null;
    const terminalRows = this.tui.terminal.rows;
    const pageSize = Math.max(5, Math.floor(terminalRows * 0.3));

    const visualLines = this.buildVisualLineMap(this.lastWidth);
    const currentVisualLine = this.findCurrentVisualLine(visualLines);
    const targetVisualLine = Math.max(
      0,
      Math.min(visualLines.length - 1, currentVisualLine + direction * pageSize),
    );

    this.moveToVisualLine(visualLines, currentVisualLine, targetVisualLine);
  }

  private moveWordBackwards(): void {
    this.lastAction = null;
    const currentLine = this.state.lines[this.state.cursorLine] || "";

    // If at start of line, move to end of previous line
    if (this.state.cursorCol === 0) {
      if (this.state.cursorLine > 0) {
        this.state.cursorLine--;
        const prevLine = this.state.lines[this.state.cursorLine] || "";
        this.setCursorCol(prevLine.length);
      }
      return;
    }

    this.setCursorCol(
      findWordBackward(currentLine, this.state.cursorCol, {
        segment: (text) => this.segment(text, "word"),
        isAtomicSegment: isPasteMarker,
      }),
    );
  }

  /**
   * Yank (paste) the most recent kill ring entry at cursor position.
   */
  private yank(): void {
    if (this.killRing.length === 0) return;

    this.pushUndoSnapshot();

    const text = this.killRing.peek();
    if (text === undefined) return;
    this.insertYankedText(text);

    this.lastAction = "yank";
  }

  /**
   * Cycle through kill ring (only works immediately after yank or yank-pop).
   * Replaces the last yanked text with the previous entry in the ring.
   */
  private yankPop(): void {
    // Only works if we just yanked and have more than one entry
    if (this.lastAction !== "yank" || this.killRing.length <= 1) return;

    this.pushUndoSnapshot();

    // Delete the previously yanked text (still at end of ring before rotation)
    this.deleteYankedText();

    // Rotate the ring: move end to front
    this.killRing.rotate();

    // Insert the new most recent entry (now at end after rotation)
    const text = this.killRing.peek();
    if (text === undefined) return;
    this.insertYankedText(text);

    this.lastAction = "yank";
  }

  /**
   * Insert text at cursor position (used by yank operations).
   */
  private insertYankedText(text: string): void {
    this.exitHistoryBrowsing();
    const lines = text.split("\n");

    if (lines.length === 1) {
      // Single line - insert at cursor
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const before = currentLine.slice(0, this.state.cursorCol);
      const after = currentLine.slice(this.state.cursorCol);
      this.state.lines[this.state.cursorLine] = before + text + after;
      this.setCursorCol(this.state.cursorCol + text.length);
    } else {
      // Multi-line insert
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const before = currentLine.slice(0, this.state.cursorCol);
      const after = currentLine.slice(this.state.cursorCol);

      // First line merges with text before cursor
      this.state.lines[this.state.cursorLine] = before + (lines[0] || "");

      // Insert middle lines
      for (let i = 1; i < lines.length - 1; i++) {
        this.state.lines.splice(this.state.cursorLine + i, 0, lines[i] || "");
      }

      // Last line merges with text after cursor
      const lastLineIndex = this.state.cursorLine + lines.length - 1;
      this.state.lines.splice(lastLineIndex, 0, (lines[lines.length - 1] || "") + after);

      // Update cursor position
      this.state.cursorLine = lastLineIndex;
      this.setCursorCol((lines[lines.length - 1] || "").length);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  /**
   * Delete the previously yanked text (used by yank-pop).
   * The yanked text is derived from killRing[end] since it hasn't been rotated yet.
   */
  private deleteYankedText(): void {
    const yankedText = this.killRing.peek();
    if (!yankedText) return;

    const yankLines = yankedText.split("\n");

    if (yankLines.length === 1) {
      // Single line - delete backward from cursor
      const currentLine = this.state.lines[this.state.cursorLine] || "";
      const deleteLen = yankedText.length;
      const before = currentLine.slice(0, this.state.cursorCol - deleteLen);
      const after = currentLine.slice(this.state.cursorCol);
      this.state.lines[this.state.cursorLine] = before + after;
      this.setCursorCol(this.state.cursorCol - deleteLen);
    } else {
      // Multi-line delete - cursor is at end of last yanked line
      const startLine = this.state.cursorLine - (yankLines.length - 1);
      const startCol = (this.state.lines[startLine] || "").length - (yankLines[0] || "").length;

      // Get text after cursor on current line
      const afterCursor = (this.state.lines[this.state.cursorLine] || "").slice(
        this.state.cursorCol,
      );

      // Get text before yank start position
      const beforeYank = (this.state.lines[startLine] || "").slice(0, startCol);

      // Remove all lines from startLine to cursorLine and replace with merged line
      this.state.lines.splice(startLine, yankLines.length, beforeYank + afterCursor);

      // Update cursor
      this.state.cursorLine = startLine;
      this.setCursorCol(startCol);
    }

    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  private pushUndoSnapshot(): void {
    this.undoStack.push(this.createSnapshot());
    this.redoStack.clear();
  }

  private createSnapshot(): EditorSnapshot {
    return {
      state: this.state,
      pastes: this.pastes,
      pasteCounter: this.pasteCounter,
    };
  }

  private undo(): void {
    this.cancelAutocomplete();
    this.exitHistoryBrowsing();
    const snapshot = this.undoStack.pop();
    if (!snapshot) return;
    this.redoStack.push(this.createSnapshot());
    this.restoreSnapshot(snapshot);
  }

  private redo(): void {
    this.cancelAutocomplete();
    this.exitHistoryBrowsing();
    const snapshot = this.redoStack.pop();
    if (!snapshot) return;
    this.undoStack.push(this.createSnapshot());
    this.restoreSnapshot(snapshot);
  }

  private restoreSnapshot(snapshot: EditorSnapshot): void {
    this.state = snapshot.state;
    this.pastes = snapshot.pastes;
    this.pasteCounter = snapshot.pasteCounter;
    this.lastAction = null;
    this.preferredVisualCol = null;
    this.snappedFromCursorCol = null;
    this.scrollOffset = 0;
    this.markTextChanged();
    if (this.onChange) {
      this.onChange(this.getText());
    }
  }

  /**
   * Jump to the first occurrence of a character in the specified direction.
   * Multi-line search. Case-sensitive. Skips the current cursor position.
   */
  private jumpToChar(char: string, direction: "forward" | "backward"): void {
    this.lastAction = null;
    const isForward = direction === "forward";
    const lines = this.state.lines;

    const end = isForward ? lines.length : -1;
    const step = isForward ? 1 : -1;

    for (let lineIdx = this.state.cursorLine; lineIdx !== end; lineIdx += step) {
      const line = lines[lineIdx] || "";
      const isCurrentLine = lineIdx === this.state.cursorLine;

      // Current line: start after/before cursor; other lines: search full line
      const searchFrom = isCurrentLine
        ? isForward
          ? this.state.cursorCol + 1
          : this.state.cursorCol - 1
        : undefined;

      const idx = isForward ? line.indexOf(char, searchFrom) : line.lastIndexOf(char, searchFrom);

      if (idx !== -1) {
        this.state.cursorLine = lineIdx;
        this.setCursorCol(idx);
        return;
      }
    }
    // No match found - cursor stays in place
  }

  private moveWordForwards(): void {
    this.lastAction = null;
    const currentLine = this.state.lines[this.state.cursorLine] || "";

    // If at end of line, move to start of next line
    if (this.state.cursorCol >= currentLine.length) {
      if (this.state.cursorLine < this.state.lines.length - 1) {
        this.state.cursorLine++;
        this.setCursorCol(0);
      }
      return;
    }

    this.setCursorCol(
      findWordForward(currentLine, this.state.cursorCol, {
        segment: (text) => this.segment(text, "word"),
        isAtomicSegment: isPasteMarker,
      }),
    );
  }

  // Command palette only allowed on the first line of the editor
  private isSlashMenuAllowed(): boolean {
    return this.state.cursorLine === 0;
  }

  // Helper method to check if cursor is at start of message (for slash command detection)
  private isAtStartOfMessage(): boolean {
    if (!this.isSlashMenuAllowed()) return false;
    const currentLine = this.state.lines[this.state.cursorLine] || "";
    const beforeCursor = currentLine.slice(0, this.state.cursorCol);
    return beforeCursor.trim() === "" || beforeCursor.trim() === "/";
  }

  private isInCommandPaletteContext(textBeforeCursor: string): boolean {
    const trimmed = textBeforeCursor.trimStart();
    return (
      this.isSlashMenuAllowed() &&
      (trimmed.startsWith("/") ||
        trimmed.startsWith("!") ||
        trimmed.startsWith(":") ||
        trimmed.startsWith(">"))
    );
  }

  private isBareCommandPaletteContext(textBeforeCursor: string): boolean {
    const trimmed = textBeforeCursor.trimStart();
    const isDollarLauncher =
      trimmed.startsWith("$") && this.autocompleteTriggerCharacters.includes("$");
    return (
      (this.isInCommandPaletteContext(textBeforeCursor) || isDollarLauncher) &&
      !trimmed.includes(" ")
    );
  }

  private getCommandPalettePrefix(snapshot: AutocompleteRequestSnapshot): string | undefined {
    if (snapshot.cursor.line !== 0) return undefined;
    const line = snapshot.lines[snapshot.cursor.line] ?? "";
    const textBeforeCursor = line.slice(0, snapshot.cursor.col);
    return /^\s*((?:\/|\$|!|:|>)[^\s]*)$/u.exec(textBeforeCursor)?.[1];
  }

  // Autocomplete methods
  /**
   * Find the best autocomplete item index for the given prefix.
   * Returns -1 if no match is found.
   *
   * Match priority:
   * 1. Exact match (prefix === item.value) -> always selected
   * 2. Prefix match -> first item whose value starts with prefix
   * 3. No match -> -1 (keep default highlight)
   *
   * Matching is case-sensitive and checks item.value only.
   */
  private getBestAutocompleteMatchIndex(
    items: Array<{ value: string; label: string }>,
    prefix: string,
  ): number {
    if (!prefix) return -1;

    let firstPrefixIndex = -1;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item === undefined) continue;
      const value = item.value;
      if (value === prefix) {
        return i; // Exact match always wins
      }
      if (firstPrefixIndex === -1 && value.startsWith(prefix)) {
        firstPrefixIndex = i;
      }
    }

    return firstPrefixIndex;
  }

  private createAutocompleteList(
    prefix: string,
    items: Array<{ value: string; label: string; description?: string }>,
  ): SelectList {
    const layout = isCommandPalettePrefix(prefix) ? COMMAND_PALETTE_SELECT_LIST_LAYOUT : undefined;
    return new SelectList(items, this.autocompleteMaxVisible, this.theme.selectList, layout);
  }

  private tryTriggerAutocomplete(): void {
    this.requestAutocomplete({ force: false, explicitTab: false });
  }

  private handleTabCompletion(): void {
    if (!this.autocompleteProvider) return;

    const currentLine = this.state.lines[this.state.cursorLine] || "";
    const beforeCursor = currentLine.slice(0, this.state.cursorCol);

    if (this.isInCommandPaletteContext(beforeCursor) && !beforeCursor.trimStart().includes(" ")) {
      this.handleCommandPaletteCompletion();
    } else {
      this.forceFileAutocomplete();
    }
  }

  private handleCommandPaletteCompletion(): void {
    this.requestAutocomplete({ force: false, explicitTab: true });
  }

  private forceFileAutocomplete(): void {
    this.requestAutocomplete({ force: true, explicitTab: true });
  }

  private requestAutocomplete(options: { force: boolean; explicitTab: boolean }): void {
    if (!this.autocompleteProvider) return;

    if (options.force) {
      const shouldTrigger =
        !this.autocompleteProvider.shouldTriggerFileCompletion ||
        this.autocompleteProvider.shouldTriggerFileCompletion(
          this.state.lines,
          this.state.cursorLine,
          this.state.cursorCol,
        );
      if (!shouldTrigger) {
        return;
      }
    }

    this.cancelAutocompleteRequest();
    this.autocompleteRequestPending = true;
    const startToken = ++this.autocompleteStartToken;

    const debounceMs = this.getAutocompleteDebounceMs(options);
    if (debounceMs > 0) {
      this.autocompleteDebounceTimer = setTimeout(() => {
        this.autocompleteDebounceTimer = undefined;
        void this.startAutocompleteRequest(startToken, options);
      }, debounceMs);
      return;
    }

    void this.startAutocompleteRequest(startToken, options);
  }

  private async startAutocompleteRequest(
    startToken: number,
    options: { force: boolean; explicitTab: boolean },
  ): Promise<void> {
    const previousTask = this.autocompleteRequestTask;
    this.autocompleteRequestTask = (async () => {
      await previousTask;
      if (
        this.isDisposed ||
        startToken !== this.autocompleteStartToken ||
        !this.autocompleteProvider
      ) {
        return;
      }

      const controller = new AbortController();
      this.autocompleteAbort = controller;
      const requestId = ++this.autocompleteRequestId;
      const snapshot = this.createAutocompleteSnapshot();

      await this.runAutocompleteRequest(requestId, controller, snapshot, options);
    })();
    await this.autocompleteRequestTask;
  }

  private setAutocompleteTriggerCharacters(triggerCharacters: string[]): void {
    const next = [...DEFAULT_AUTOCOMPLETE_TRIGGER_CHARACTERS];
    for (const character of triggerCharacters) {
      if (
        character.length !== 1 ||
        character === "/" ||
        isWhitespaceChar(character) ||
        next.includes(character)
      ) {
        continue;
      }
      next.push(character);
    }
    this.autocompleteTriggerCharacters = next;
    this.autocompleteTriggerPattern = buildTriggerPattern(next);
    this.autocompleteDebouncePattern = buildDebouncePattern(next);
  }

  private getAutocompleteDebounceMs(options: { force: boolean; explicitTab: boolean }): number {
    if (options.explicitTab || options.force) {
      return 0;
    }

    const currentLine = this.state.lines[this.state.cursorLine] || "";
    const textBeforeCursor = currentLine.slice(0, this.state.cursorCol);
    if (this.isBareCommandPaletteContext(textBeforeCursor)) {
      return 0;
    }
    return this.autocompleteDebouncePattern.test(textBeforeCursor)
      ? ATTACHMENT_AUTOCOMPLETE_DEBOUNCE_MS
      : 0;
  }

  private async runAutocompleteRequest(
    requestId: number,
    controller: AbortController,
    snapshot: AutocompleteRequestSnapshot,
    options: { force: boolean; explicitTab: boolean },
  ): Promise<void> {
    if (!this.autocompleteProvider) return;

    let suggestions: AutocompleteSuggestions | null;
    try {
      suggestions = await this.autocompleteProvider.getSuggestions(
        snapshot.lines,
        snapshot.cursor.line,
        snapshot.cursor.col,
        {
          signal: controller.signal,
          force: options.force,
          snapshot,
        },
      );
    } catch {
      if (this.isAutocompleteRequestCurrent(requestId, controller, snapshot)) {
        this.autocompleteAbort = undefined;
        this.autocompleteRequestPending = false;
        this.clearAutocompleteUi();
        this.tui.requestRender();
      }
      return;
    }

    if (!this.isAutocompleteRequestCurrent(requestId, controller, snapshot)) {
      return;
    }

    this.autocompleteAbort = undefined;
    this.autocompleteRequestPending = false;

    if (!suggestions || !Array.isArray(suggestions.items) || suggestions.items.length === 0) {
      const commandPrefix = this.getCommandPalettePrefix(snapshot);
      const emptyPrefix =
        suggestions !== null && typeof suggestions.prefix === "string"
          ? suggestions.prefix
          : commandPrefix;
      if (emptyPrefix !== undefined) {
        this.applyAutocompleteSuggestions({ items: [], prefix: emptyPrefix }, "regular");
      } else {
        this.cancelAutocomplete();
      }
      this.tui.requestRender();
      return;
    }

    if (options.force && options.explicitTab && suggestions.items.length === 1) {
      const item = suggestions.items[0];
      if (item === undefined) return;
      this.pushUndoSnapshot();
      this.lastAction = null;
      const result = this.autocompleteProvider.applyCompletion(
        this.state.lines,
        this.state.cursorLine,
        this.state.cursorCol,
        item,
        suggestions.prefix,
      );
      this.state.lines = result.lines;
      this.state.cursorLine = result.cursorLine;
      this.setCursorCol(result.cursorCol);
      if (this.onChange) this.onChange(this.getText());
      this.tui.requestRender();
      return;
    }

    this.applyAutocompleteSuggestions(suggestions, options.force ? "force" : "regular");
    this.tui.requestRender();
  }

  private isAutocompleteRequestCurrent(
    requestId: number,
    controller: AbortController,
    snapshot: AutocompleteRequestSnapshot,
  ): boolean {
    return (
      !this.isDisposed &&
      !controller.signal.aborted &&
      requestId === this.autocompleteRequestId &&
      this.getText() === snapshot.text &&
      this.state.cursorLine === snapshot.cursor.line &&
      this.state.cursorCol === snapshot.cursor.col
    );
  }

  private createAutocompleteSnapshot(): AutocompleteRequestSnapshot {
    const lines = Object.freeze([...this.state.lines]);
    const cursor = Object.freeze({ line: this.state.cursorLine, col: this.state.cursorCol });
    return Object.freeze({ text: lines.join("\n"), lines, cursor });
  }

  private applyAutocompleteSuggestions(
    suggestions: AutocompleteSuggestions,
    state: "regular" | "force",
  ): void {
    const wasOpen = this.autocompleteState !== null;
    this.autocompletePrefix = suggestions.prefix;
    this.autocompleteList = this.createAutocompleteList(suggestions.prefix, suggestions.items);
    this.autocompleteList.onSelect = () => this.acceptAutocomplete("confirm");
    this.autocompleteList.onCancel = () => this.cancelAutocomplete();

    const bestMatchIndex = this.getBestAutocompleteMatchIndex(
      suggestions.items,
      suggestions.prefix,
    );
    if (bestMatchIndex >= 0) {
      this.autocompleteList.setSelectedIndex(bestMatchIndex);
    }

    this.autocompleteState = state;
    if (!wasOpen) this.showAutocompleteOverlay();
  }

  /** Keep autocomplete above the composer without growing the editor layout. */
  private showAutocompleteOverlay(): void {
    if (this.paletteOverlayHandle !== undefined || this.autocompleteList === undefined) return;
    const framed = isCommandPalettePrefix(this.autocompletePrefix);
    this.paletteOverlayFramed = framed;
    this.paletteOverlayOptions = {
      nonCapturing: true,
      pointerPolicy: "full",
      anchor: "bottom-left",
      offsetY: -(this.lastRenderHeight + 1),
      anchorComponent: this,
      anchorGap: 1,
      minHeight: 2,
      // The list gets one optional scroll-info row; framed palettes add their
      // two board edges to the same height constraint.
      maxHeight: this.autocompleteMaxVisible + (framed ? PALETTE_FRAME_ROWS + 1 : 1),
      visible: () =>
        !this.isDisposed &&
        this.focused &&
        this.autocompleteState !== null &&
        this.autocompleteList !== undefined,
    };
    const overlay = new AutocompleteOverlayList(
      () => this.autocompleteList,
      () => this.paddingX,
      () => this.autocompleteMaxVisible,
      framed,
      () => (framed ? "command palette" : "suggestions"),
      () => this.borderColor,
      (text) => this.theme.selectList.selectedText(text),
      (text) => this.theme.selectList.description(text),
    );
    this.paletteOverlayHandle = this.tui.showOverlay(overlay, this.paletteOverlayOptions);
  }

  private getPaletteWidth(width: number): number {
    const renderWidth = Math.max(1, Math.floor(width));
    const terminalWidth = Math.max(1, this.tui.terminal.columns);
    const availableWidth = Math.max(1, terminalWidth - PALETTE_SIDE_MARGIN * 2);
    return Math.max(1, Math.min(PALETTE_MAX_WIDTH, renderWidth, availableWidth));
  }

  private hideAutocompleteOverlay(): void {
    this.paletteOverlayHandle?.hide();
    this.paletteOverlayHandle = undefined;
    this.paletteOverlayOptions = undefined;
    this.paletteOverlayFramed = false;
  }

  private cancelAutocompleteRequest(): void {
    this.autocompleteStartToken += 1;
    this.autocompleteRequestPending = false;
    if (this.autocompleteDebounceTimer) {
      clearTimeout(this.autocompleteDebounceTimer);
      this.autocompleteDebounceTimer = undefined;
    }
    this.autocompleteAbort?.abort();
    this.autocompleteAbort = undefined;
  }

  private clearAutocompleteUi(): void {
    this.autocompleteState = null;
    this.autocompleteList = undefined;
    this.autocompletePrefix = "";
    this.hideAutocompleteOverlay();
  }

  private cancelAutocomplete(): void {
    this.cancelAutocompleteRequest();
    this.clearAutocompleteUi();
  }

  public isShowingAutocomplete(): boolean {
    return this.autocompleteState !== null;
  }

  /**
   * Re-run the autocomplete request for the current text context. A
   * transactional editor replacement (extension setEditorComponent) restores
   * only the draft text, so an open slash palette would otherwise drop
   * silently; the host calls this right after the swap to surface it again.
   */
  retriggerAutocomplete(): void {
    if (!this.autocompleteProvider || this.isDisposed) return;
    const currentLine = this.state.lines[this.state.cursorLine] ?? "";
    const beforeCursor = currentLine.slice(0, this.state.cursorCol);
    if (this.isBareCommandPaletteContext(beforeCursor)) {
      this.handleCommandPaletteCompletion();
    } else if (this.autocompleteTriggerPattern.test(beforeCursor)) {
      this.tryTriggerAutocomplete();
    }
  }

  dispose(): void {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.cancelAutocomplete();
  }

  private updateAutocomplete(): void {
    if (!this.autocompleteState || !this.autocompleteProvider) return;
    this.requestAutocomplete({ force: this.autocompleteState === "force", explicitTab: false });
  }
}
