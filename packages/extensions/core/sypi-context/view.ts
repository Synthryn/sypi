/**
 * sypi-context/view — the composition view: proportional context-window map,
 * a dotted-leader legend, and an Enter-opened content preview per category.
 * Mounted anchored (never fullscreen); map cells use Block Elements only
 * (glyph-gate legal). Theme access is the injected `Fg` seam for headless tests.
 */
import {
  type ThemeColor,
  clampLines,
  hstack,
  rowBudget,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  Key,
  matchesKey,
  type PointerIntent,
  type RenderContext,
  wrapTextWithAnsi,
} from "@synthryn/sypi-tui";

import {
  buildUsageMap,
  collectPreviewEntries,
  fmtPercent,
  fmtTokens,
  MAP_COLUMNS,
  type PreviewEntry,
  type UsageCategory,
  type UsageMapCell,
  type UsageSnapshot,
} from "./usage.ts";

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

/**
 * A mutable legend slot the centered frame draws on its bottom rule. When
 * present, the view writes its current hint here (and omits the inline hint
 * line) so the framed footer owns the legend; when absent the view renders the
 * hint inline (the standalone/anchored path the component tests drive).
 */
export interface HintRef {
  text: string;
}

const FULL_CELL = "█"; // full block
const PART_CELL = "▓"; // dark shade
const COMPACTED_CELL = "▒"; // medium shade
const FREE_CELL = "░"; // light shade

/**
 * Rows visible at once in the legend (the map is the same height) and in the
 * preview body. Sized from the terminal height via core's `rowBudget()` — 12
 * on a desktop/unknown terminal, fewer on a short phone viewport where a fixed
 * window would overrun the few rows there are. Read per use rather than
 * captured at load: a terminal resized mid-session has to re-window, which is
 * the case this sizing exists for.
 */
const visibleRows = rowBudget;
/** Content lines kept per preview entry before eliding. */
const PREVIEW_ENTRY_MAX_LINES = 14;
/** Minimum width for the side-by-side map + legend layout. */
const MAP_MIN_WIDTH = 48;
/** At/above this frame width the map widens to fill the roomier layout. */
const WIDE_MAP_MIN = 68;
/** Map columns in a wide frame (a finer proportional picture than the base). */
const WIDE_MAP_COLUMNS = 16;
const MAP_GAP = 2;

export const USAGE_HINT =
  "↑↓/wheel move · pgup/pgdn page · enter/click preview · v cycle view · esc close";
const PREVIEW_HINT = "↑↓/wheel scroll · pgup/pgdn page · esc back";

/**
 * What controls each expensive section, so the /tokens screen says where to
 * change what it shows. Lowercase, no trailing period; message categories all
 * drain with a fresh session.
 */
function controlledBy(categoryId: string | undefined): string | undefined {
  switch (categoryId) {
    case "system-prompt":
      return "edit the profile in /settings → profiles";
    case "system-tools":
      return "builtin tools ship with the agent; toggle extension tools in /extensions";
    case "custom-tools":
      return "toggle extension tools in /extensions";
    case "mcp-tools":
      return "remove or disable servers in /settings → integrations";
    case "context-files":
      return "edit the listed files";
    case "skills":
      return "edit or remove the listed skill files";
    case "user-messages":
    case "agent-text":
    case "agent-thinking":
    case "agent-tool-calls":
    case "tool-output":
    case "extension-messages":
    case "compacted":
      return "start a fresh session to drop conversation tokens";
    default:
      return undefined;
  }
}

/** One legend line: a category at a depth, or the trailing free-space row. */
type LegendRow =
  | { kind: "category"; category: UsageCategory; depth: number; rootId: string }
  | { kind: "free"; tokens: number };

/** Stable theme colour for one top-level category across map and legend. */
function categoryColor(categoryId: string | undefined): ThemeColor {
  switch (categoryId) {
    case "system-prompt":
    case "system-tools":
      return "mdHeading";
    case "custom-tools":
      return "accent";
    case "mcp-tools":
      return "mdLink";
    case "context-files":
      return "mdCodeBlock";
    case "skills":
      return "customMessageLabel";
    case "user-messages":
      return "syntaxString";
    case "agent-text":
      return "syntaxFunction";
    case "agent-thinking":
      return "thinkingHigh";
    case "agent-tool-calls":
      return "syntaxKeyword";
    case "tool-output":
      return "toolOutput";
    case "extension-messages":
      return "syntaxType";
    case "compacted":
      return "warning";
    default:
      return "muted";
  }
}

/** Top-level categories plus tool-output's per-tool children, free space last. */
function buildLegendRows(snapshot: UsageSnapshot): LegendRow[] {
  const rows: LegendRow[] = [];
  for (const category of snapshot.categories) {
    rows.push({ kind: "category", category, depth: 0, rootId: category.id });
    if (category.id !== "tool-output") continue;
    for (const child of category.children ?? []) {
      rows.push({ kind: "category", category: child, depth: 1, rootId: category.id });
    }
  }
  const window = snapshot.reported?.contextWindow;
  if (window !== undefined && window > 0) {
    rows.push({ kind: "free", tokens: Math.max(0, window - snapshot.estimatedTokens) });
  }
  return rows;
}

/** Header: host total verbatim beside the honest per-item sum. */
export function usageHeaderLine(snapshot: UsageSnapshot): string {
  const est = `≈${fmtTokens(snapshot.estimatedTokens)} itemised`;
  const reported = snapshot.reported;
  if (reported === undefined) return `context — ${est} (no usage data yet)`;
  if (reported.tokens === null) {
    return `context — ?/${fmtTokens(reported.contextWindow)} · ${est}`;
  }
  const percent = reported.percent === null ? "" : ` (${Math.round(reported.percent)}%)`;
  return `context — ${fmtTokens(reported.tokens)}/${fmtTokens(reported.contextWindow)}${percent} · ${est}`;
}

/** Plain (uncoloured) legend label without the marker glyph. */
function legendLabel(row: LegendRow): string {
  if (row.kind === "free") return "free space";
  return row.category.label;
}

function legendMarker(row: LegendRow): string {
  if (row.kind === "free") return FREE_CELL;
  if (row.depth > 0) return "·";
  return row.rootId === "compacted" ? COMPACTED_CELL : FULL_CELL;
}

function legendTokens(row: LegendRow): number {
  return row.kind === "free" ? row.tokens : row.category.tokens;
}

/** Plain text legend lines (tool result + non-TUI fallback), dotted leaders included. */
export function renderUsageLines(snapshot: UsageSnapshot): string[] {
  const rows = buildLegendRows(snapshot);
  const window = snapshot.reported?.contextWindow;
  const lines = [usageHeaderLine(snapshot)];
  if (snapshot.reported === undefined) {
    lines.push("per-item chars/4 estimates; host total appears after the first turn");
  }
  const labelWidth = Math.max(1, ...rows.map((row) => legendLabel(row).length + 2 * rowDepth(row)));
  const tokenWidth = Math.max(1, ...rows.map((row) => fmtTokens(legendTokens(row)).length));
  for (const row of rows) {
    const indent = "  ".repeat(rowDepth(row));
    const label = `${indent}${legendLabel(row)}`;
    const dots = ".".repeat(Math.max(2, labelWidth - label.length + 2));
    const tokens = fmtTokens(legendTokens(row)).padStart(tokenWidth);
    const pct =
      window !== undefined && window > 0
        ? `  ${fmtPercent(legendTokens(row) / window).padStart(5)}`
        : "";
    lines.push(`  ${label} ${dots} ${tokens}${pct}`);
  }
  return lines;
}

function rowDepth(row: LegendRow): number {
  return row.kind === "category" ? row.depth : 0;
}

export interface UsageViewDeps {
  snapshot: UsageSnapshot;
  fg: Fg;
  /** Close the whole board (Esc from the legend). */
  done: () => void;
  /** When set, hints go to the framed footer instead of an inline row. */
  hint?: HintRef;
}

/**
 * The interactive composition view: arrows or wheel move the legend cursor;
 * Enter or click opens a preview; arrows or wheel scroll it; Esc returns.
 */
export function createUsageView(deps: UsageViewDeps): Component {
  const snapshot = deps.snapshot;
  const fg = deps.fg;
  // Framed: write the hint to the frame's footer slot, no inline row. Standalone
  // (anchored / component tests): render the hint inline as the last body line.
  const hintTail = (text: string): string[] => {
    if (deps.hint !== undefined) {
      deps.hint.text = text;
      return [];
    }
    return [fg("dim", text)];
  };
  const rows = buildLegendRows(snapshot);
  const selectableCount = rows.filter((row) => row.kind === "category").length;
  let selected = 0;
  let offset = 0;
  let preview:
    | {
        category: UsageCategory;
        lines: string[];
        width: number;
        /** system-prompt previews show the whole prompt, never per-entry elided. */
        fullPrompt: boolean;
      }
    | undefined;
  let previewOffset = 0;
  let legendPointerColumn = 0;
  let legendPointerWidth = 1;
  let legendPointerSpans: Array<{ row: number; height: number; index: number }> = [];

  const moveBy = (delta: number): void => {
    if (selectableCount === 0) return;
    selected = Math.min(selectableCount - 1, Math.max(0, selected + delta));
    if (selected < offset) offset = selected;
    // Scroll through to the trailing free-space row once the cursor bottoms out.
    const lastVisible = selected === selectableCount - 1 ? rows.length - 1 : selected;
    if (lastVisible >= offset + visibleRows()) offset = lastVisible - visibleRows() + 1;
  };

  const openPreview = (): void => {
    const row = rows[selected];
    if (row === undefined || row.kind !== "category") return;
    const fullPrompt =
      row.category.id === "system-prompt" && (snapshot.systemPrompt ?? "").length > 0;
    preview = { category: row.category, lines: [], width: -1, fullPrompt };
    previewOffset = 0;
  };

  const renderLegendRow = (row: LegendRow, index: number, width: number): string => {
    const isSelected = index === selected && row.kind === "category";
    const cursor = isSelected ? fg("accent", "→ ") : "  ";
    const depth = rowDepth(row);
    const indent = "  ".repeat(depth);
    const marker = legendMarker(row);
    const markerColor: ThemeColor = row.kind === "free" ? "dim" : categoryColor(row.rootId);
    const label = legendLabel(row);
    const labelColor: ThemeColor = isSelected ? "accent" : depth > 0 ? "muted" : "text";
    const tokens = fmtTokens(legendTokens(row));
    const window = snapshot.reported?.contextWindow;
    const pct = window !== undefined && window > 0 ? fmtPercent(legendTokens(row) / window) : "";
    // Column math on plain strings; colour is applied per segment afterwards.
    const plainLeft = `${indent}${marker} ${label}`;
    const plainRight = `${tokens}${pct === "" ? "" : `  ${pct.padStart(5)}`}`;
    const leader = Math.max(2, width - 2 - plainLeft.length - plainRight.length - 2);
    return (
      cursor +
      indent +
      fg(markerColor, marker) +
      " " +
      fg(labelColor, label) +
      " " +
      fg("dim", ".".repeat(leader)) +
      " " +
      fg(isSelected ? "accent" : "muted", tokens) +
      (pct === "" ? "" : `  ${fg("dim", pct.padStart(5))}`)
    );
  };

  const mapCell = (cell: UsageMapCell): string => {
    if (cell.fill === "free") return fg("dim", FREE_CELL);
    const glyph =
      cell.categoryId === "compacted"
        ? COMPACTED_CELL
        : cell.fill === "full"
          ? FULL_CELL
          : PART_CELL;
    return fg(categoryColor(cell.categoryId), glyph);
  };

  // The dotted-leader legend column, rendered to whatever width the layout
  // hands it - the map's leftover under hstack, or the full frame when the map
  // is gone. Each top-level row carries a dim controlled-by hint under it.
  const legendColumn = (legendWidth: number): string[] => {
    const visible = rows.slice(offset, offset + visibleRows());
    const lines: string[] = [];
    const pointerSpans: Array<{ row: number; height: number; index: number }> = [];
    visible.forEach((row, i) => {
      const start = lines.length;
      lines.push(renderLegendRow(row, offset + i, legendWidth));
      if (row.kind === "category" && row.depth === 0) {
        const hint = controlledBy(row.category.id);
        if (hint !== undefined) {
          const wrapWidth = Math.max(10, legendWidth - 4);
          for (const line of wrapTextWithAnsi(hint, wrapWidth)) {
            lines.push(`    ${fg("dim", line)}`);
          }
        }
      }
      if (row.kind === "category") {
        pointerSpans.push({ row: start, height: lines.length - start, index: offset + i });
      }
    });
    if (rows.length > visibleRows()) {
      lines.push(fg("dim", `  (${Math.min(offset + visibleRows(), rows.length)}/${rows.length})`));
    }
    legendPointerSpans = pointerSpans;
    return lines;
  };

  const renderLegend = (width: number): string[] => {
    const header = fg("accent", usageHeaderLine(snapshot));
    // Narrow (below the side-by-side floor): the map drops and the legend takes
    // the full width.
    const columns = width >= WIDE_MAP_MIN ? WIDE_MAP_COLUMNS : MAP_COLUMNS;
    const map = width >= MAP_MIN_WIDTH ? buildUsageMap(snapshot, columns) : undefined;
    if (map === undefined) {
      legendPointerColumn = 0;
      legendPointerWidth = width;
      return [header, ...legendColumn(width), ...hintTail(USAGE_HINT)];
    }
    const mapLines = Array.from({ length: map.rows }, (_, row) => {
      const start = row * map.columns;
      return map.cells
        .slice(start, start + map.columns)
        .map((cell) => mapCell(cell))
        .join("");
    });
    // Map on the left at its fixed cell width, dotted-leader legend growing to
    // fill the rest — the wide centered frame's side-by-side composition layout.
    const body = hstack(
      [
        { child: () => mapLines, size: map.columns },
        { child: (w) => legendColumn(w), size: "grow" },
      ],
      { gap: MAP_GAP },
    )(width);
    legendPointerColumn = map.columns + MAP_GAP;
    legendPointerWidth = Math.max(1, width - legendPointerColumn);
    return [header, ...body, ...hintTail(USAGE_HINT)];
  };

  /** The system prompt in full: wrapped, uncapped, scrollable via previewOffset. */
  const fullPromptBody = (width: number): string[] => {
    const wrapWidth = Math.max(10, width - 4);
    const lines: string[] = [];
    for (const paragraph of sanitize(snapshot.systemPrompt ?? "").split("\n")) {
      const wrapped = wrapTextWithAnsi(paragraph, wrapWidth);
      for (const line of wrapped.length === 0 ? [""] : wrapped) {
        lines.push(line === "" ? "" : `    ${line}`);
      }
    }
    return lines;
  };

  const previewBody = (category: UsageCategory, width: number): string[] => {
    if (preview?.fullPrompt === true) return fullPromptBody(width);
    const wrapWidth = Math.max(10, width - 4);
    const entries = collectPreviewEntries(category);
    if (entries.length === 0) return [fg("dim", "  no content captured for this category")];
    const lines: string[] = [];
    entries.forEach((entry, index) => {
      if (index > 0) lines.push("");
      lines.push(`  ${entryHeader(entry, fg)}`);
      lines.push(...entryContent(entry, wrapWidth, fg));
    });
    return lines;
  };

  const renderPreview = (width: number): string[] => {
    if (preview === undefined) return [];
    if (preview.width !== width) {
      preview = { ...preview, lines: previewBody(preview.category, width), width };
    }
    const total = preview.lines.length;
    const maxOffset = Math.max(0, total - visibleRows());
    previewOffset = Math.min(previewOffset, maxOffset);
    const window = snapshot.reported?.contextWindow;
    const pct =
      window !== undefined && window > 0
        ? ` · ${fmtPercent(preview.category.tokens / window)}`
        : "";
    const header =
      fg("accent", preview.category.label) +
      fg("muted", ` — ${fmtTokens(preview.category.tokens)}${pct}`);
    const controlled = controlledBy(preview.category.id);
    const body = preview.lines.slice(previewOffset, previewOffset + visibleRows());
    const scroll =
      total > visibleRows()
        ? [fg("dim", `  (${Math.min(previewOffset + visibleRows(), total)}/${total})`)]
        : [];
    return [
      header,
      ...(controlled === undefined ? [] : [fg("dim", `  ${controlled}`)]),
      ...body,
      ...scroll,
      ...hintTail(PREVIEW_HINT),
    ];
  };

  const handleLegendPointer = (index: number, intent: PointerIntent): void => {
    if (intent.kind === "dismiss") {
      deps.done();
      return;
    }
    if (intent.kind === "scroll") {
      moveBy(intent.delta);
      return;
    }
    selected = index;
    if (intent.kind === "activate") openPreview();
  };

  const handlePreviewPointer = (intent: PointerIntent): void => {
    if (intent.kind === "dismiss") {
      preview = undefined;
      return;
    }
    if (intent.kind === "scroll") {
      previewOffset = Math.max(0, previewOffset + intent.delta);
    }
  };

  const publishLegendRegions = (
    context: RenderContext | undefined,
    width: number,
    height: number,
  ): void => {
    if (context === undefined) return;
    context.publish({
      id: "context-usage-surface",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, height),
      handlePointer: (intent) => {
        if (intent.kind === "dismiss") deps.done();
      },
    });
    context.publish({
      id: "context-usage-wheel",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, height),
      wheelOnly: true,
      handlePointer: (intent) => {
        if (intent.kind === "scroll") moveBy(intent.delta);
      },
    });
    for (const span of legendPointerSpans) {
      context.publish({
        id: `context-usage-row-${span.index}`,
        column: legendPointerColumn,
        row: span.row + 1,
        width: legendPointerWidth,
        height: Math.max(1, span.height),
        handlePointer: (intent) => handleLegendPointer(span.index, intent),
      });
    }
  };

  return {
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      const lines = preview === undefined ? renderLegend(width) : renderPreview(width);
      if (preview === undefined) publishLegendRegions(context, width, lines.length);
      else if (context !== undefined) {
        context.publish({
          id: "context-preview",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: Math.max(1, lines.length),
          handlePointer: handlePreviewPointer,
        });
      }
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (preview !== undefined) {
        if (matchesKey(data, Key.escape)) {
          preview = undefined;
        } else if (matchesKey(data, Key.up)) previewOffset = Math.max(0, previewOffset - 1);
        else if (matchesKey(data, Key.down)) previewOffset += 1;
        else if (matchesKey(data, Key.pageUp)) {
          previewOffset = Math.max(0, previewOffset - visibleRows());
        } else if (matchesKey(data, Key.pageDown)) previewOffset += visibleRows();
        return;
      }
      if (matchesKey(data, Key.escape)) deps.done();
      else if (matchesKey(data, Key.enter)) openPreview();
      else if (matchesKey(data, Key.up)) moveBy(-1);
      else if (matchesKey(data, Key.down)) moveBy(1);
      else if (matchesKey(data, Key.pageUp)) moveBy(-visibleRows());
      else if (matchesKey(data, Key.pageDown)) moveBy(visibleRows());
    },
    invalidate(): void {
      preview = preview === undefined ? undefined : { ...preview, width: -1 };
    },
  };
}

/** Bracketed entry header: dim datetime, lead breadcrumb cell, dim token count. */
function entryHeader(entry: PreviewEntry, fg: Fg): string {
  const cells: string[] = [];
  if (entry.timestamp !== undefined) {
    cells.push(fg("dim", `[${formatTimestamp(entry.timestamp)}]`));
  }
  entry.breadcrumb.forEach((cell, index) => {
    const color: ThemeColor = index === 0 ? "mdHeading" : "muted";
    cells.push(`${fg("dim", "[")}${fg(color, inline(cell))}${fg("dim", "]")}`);
  });
  cells.push(fg("dim", fmtTokens(entry.tokens)));
  return cells.join(" ");
}

/** Sanitised, wrapped, per-entry-capped content lines under the header. */
function entryContent(entry: PreviewEntry, wrapWidth: number, fg: Fg): string[] {
  const lines: string[] = [];
  let hidden = 0;
  for (const paragraph of sanitize(entry.text).split("\n")) {
    const wrapped = wrapTextWithAnsi(paragraph, wrapWidth);
    for (const line of wrapped.length === 0 ? [""] : wrapped) {
      if (lines.length < PREVIEW_ENTRY_MAX_LINES) lines.push(line === "" ? "" : `    ${line}`);
      else hidden += 1;
    }
  }
  if (hidden === 0) return lines;
  return [...lines, `    ${fg("dim", `… +${hidden} lines`)}`];
}

/** Strip ANSI escapes and control characters so raw content cannot corrupt the TUI. */
function sanitize(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    const code = ch.charCodeAt(0);
    if (code === 0x1b) {
      // ESC: skip a CSI sequence through its final byte, or the single next char.
      i += 1;
      if (text[i] === "[") {
        i += 1;
        while (i < text.length) {
          const final = text.charCodeAt(i);
          i += 1;
          if (final >= 0x40 && final <= 0x7e) break;
        }
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === "\t") {
      out += "  ";
      i += 1;
      continue;
    }
    if (ch !== "\n" && (code < 0x20 || code === 0x7f)) {
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Collapse whitespace runs for single-line header cells. */
function inline(text: string): string {
  return sanitize(text).replace(/\s+/g, " ").trim();
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Entry-header datetime: DD-MM HH:MM:SS local time. */
function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`;
}
