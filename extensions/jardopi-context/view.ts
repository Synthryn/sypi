/**
 * jardopi-context/view — the composition view: proportional context-window map,
 * a dotted-leader legend with per-category percentages, and an Enter-opened
 * scrollable content preview per category.
 *
 * Rendered as a Convention-A **anchored** board component (mounted by index.ts
 * via `ctx.ui.custom(..., { overlay: false })` — never a fullscreen overlay).
 * The header shows the host `getContextUsage()` total **verbatim** next to the
 * honest per-item sum; the two may disagree and that gap is shown, not hidden.
 * Map cells use Block Elements only (glyph-gate legal). Theme access is the
 * injected `Fg` seam so the whole component renders headless in tests.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { Key, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { clampLines, hstack, rowBudget } from "../../core/index.ts";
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
 * Legend rows visible at once (the map is the same height), and preview body
 * lines visible at once. Both size from the terminal height via core's
 * `rowBudget()` — 12 on a desktop/unknown terminal, fewer on a short phone
 * viewport where the old fixed 12/16 windows overran the few rows there are
 * (a 16-row preview can never fit a phone) (T-360).
 */
const LEGEND_VISIBLE = rowBudget();
const PREVIEW_VISIBLE = rowBudget();
/** Content lines kept per preview entry before eliding. */
const PREVIEW_ENTRY_MAX_LINES = 14;
/** Minimum width for the side-by-side map + legend layout. */
const MAP_MIN_WIDTH = 48;
/** At/above this frame width the map widens to fill the roomier layout. */
const WIDE_MAP_MIN = 68;
/** Map columns in a wide frame (a finer proportional picture than the base). */
const WIDE_MAP_COLUMNS = 16;
const MAP_GAP = 2;

export const USAGE_HINT = "↑↓ move · enter preview · v cycle view · q/esc close";
const PREVIEW_HINT = "↑↓ scroll · q/esc back";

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

/** Marker glyph for one legend row. */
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
 * The interactive composition view: ↑↓ move the legend cursor, Enter opens the
 * hovered category's chronological content preview (↑↓ scroll, Esc back), Esc
 * from the legend closes the board. Free space trails the legend but has no
 * preview. Everything funnels through `clampLines` (width safety).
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
  let preview: { category: UsageCategory; lines: string[]; width: number } | undefined;
  let previewOffset = 0;

  const moveBy = (delta: number): void => {
    if (selectableCount === 0) return;
    selected = Math.min(selectableCount - 1, Math.max(0, selected + delta));
    if (selected < offset) offset = selected;
    // Scroll through to the trailing free-space row once the cursor bottoms out.
    const lastVisible = selected === selectableCount - 1 ? rows.length - 1 : selected;
    if (lastVisible >= offset + LEGEND_VISIBLE) offset = lastVisible - LEGEND_VISIBLE + 1;
  };

  const openPreview = (): void => {
    const row = rows[selected];
    if (row === undefined || row.kind !== "category") return;
    preview = { category: row.category, lines: [], width: -1 };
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

  // The dotted-leader legend column, rendered to whatever width the layout hands
  // it (the map's leftover under hstack, or the full frame when the map is gone).
  const legendColumn = (legendWidth: number): string[] => {
    const visible = rows.slice(offset, offset + LEGEND_VISIBLE);
    const lines = visible.map((row, i) => renderLegendRow(row, offset + i, legendWidth));
    if (rows.length > LEGEND_VISIBLE) {
      lines.push(fg("dim", `  (${Math.min(offset + LEGEND_VISIBLE, rows.length)}/${rows.length})`));
    }
    return lines;
  };

  const renderLegend = (width: number): string[] => {
    const header = fg("accent", usageHeaderLine(snapshot));
    // Narrow (below the side-by-side floor): the map drops and the legend takes
    // the full width — defined narrow behaviour (doctrine §4).
    const columns = width >= WIDE_MAP_MIN ? WIDE_MAP_COLUMNS : MAP_COLUMNS;
    const map = width >= MAP_MIN_WIDTH ? buildUsageMap(snapshot, columns) : undefined;
    if (map === undefined) return [header, ...legendColumn(width), ...hintTail(USAGE_HINT)];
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
    return [header, ...body, ...hintTail(USAGE_HINT)];
  };

  const previewBody = (category: UsageCategory, width: number): string[] => {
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
    const maxOffset = Math.max(0, total - PREVIEW_VISIBLE);
    previewOffset = Math.min(previewOffset, maxOffset);
    const window = snapshot.reported?.contextWindow;
    const pct =
      window !== undefined && window > 0
        ? ` · ${fmtPercent(preview.category.tokens / window)}`
        : "";
    const header =
      fg("accent", preview.category.label) +
      fg("muted", ` — ${fmtTokens(preview.category.tokens)}${pct}`);
    const body = preview.lines.slice(previewOffset, previewOffset + PREVIEW_VISIBLE);
    const scroll =
      total > PREVIEW_VISIBLE
        ? [fg("dim", `  (${Math.min(previewOffset + PREVIEW_VISIBLE, total)}/${total})`)]
        : [];
    return [header, ...body, ...scroll, ...hintTail(PREVIEW_HINT)];
  };

  return {
    render(width: number): string[] {
      const lines = preview === undefined ? renderLegend(width) : renderPreview(width);
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (preview !== undefined) {
        if (matchesKey(data, Key.escape)) {
          preview = undefined;
        } else if (matchesKey(data, Key.up)) previewOffset = Math.max(0, previewOffset - 1);
        else if (matchesKey(data, Key.down)) previewOffset += 1;
        else if (matchesKey(data, Key.pageUp)) {
          previewOffset = Math.max(0, previewOffset - PREVIEW_VISIBLE);
        } else if (matchesKey(data, Key.pageDown)) previewOffset += PREVIEW_VISIBLE;
        return;
      }
      if (matchesKey(data, Key.escape)) deps.done();
      else if (matchesKey(data, Key.enter)) openPreview();
      else if (matchesKey(data, Key.up)) moveBy(-1);
      else if (matchesKey(data, Key.down)) moveBy(1);
      else if (matchesKey(data, Key.pageUp)) moveBy(-LEGEND_VISIBLE);
      else if (matchesKey(data, Key.pageDown)) moveBy(LEGEND_VISIBLE);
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

/** Two-digit datetime cell. */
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
