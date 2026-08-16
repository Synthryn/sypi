/**
 * sypi-context/view — the composition view: proportional context-window map,
 * a dotted-leader legend, and an Enter-opened content preview per category.
 * Mounted anchored (never fullscreen); map cells use Block Elements only
 * (glyph-gate legal). Theme access is the injected `Fg` seam for headless tests.
 */
import { clampLines, hstack } from "@synthryn/sypi-coding-agent/extension-api";
import { Key, matchesKey, wrapTextWithAnsi } from "@synthryn/sypi-tui";
import {
  buildUsageMap,
  collectPreviewEntries,
  fmtPercent,
  fmtTokens,
  MAP_COLUMNS,
} from "./usage.js";
import {
  buildLegendRows,
  categoryColor,
  COMPACTED_CELL,
  controlledBy,
  FREE_CELL,
  FULL_CELL,
  legendLabel,
  legendMarker,
  legendTokens,
  MAP_GAP,
  MAP_MIN_WIDTH,
  PART_CELL,
  PREVIEW_ENTRY_MAX_LINES,
  PREVIEW_HINT,
  rowDepth,
  USAGE_HINT,
  usageHeaderLine,
  visibleRows,
  WIDE_MAP_COLUMNS,
  WIDE_MAP_MIN,
} from "./view-support.js";
export { USAGE_HINT, usageHeaderLine } from "./view-support.js";
/** Plain text legend lines (tool result + non-TUI fallback), dotted leaders included. */
export function renderUsageLines(snapshot) {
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
function publishReleaseRegion(context, region) {
  context.publish(region);
}
/**
 * The interactive composition view: arrows or wheel move the legend cursor;
 * Enter or click opens a preview; arrows or wheel scroll it; Esc returns.
 */
export function createUsageView(deps) {
  const snapshot = deps.snapshot;
  const fg = deps.fg;
  // Framed: write the hint to the frame's footer slot, no inline row. Standalone
  // (anchored / component tests): render the hint inline as the last body line.
  const hintTail = (text) => {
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
  let preview;
  let previewOffset = 0;
  let legendPointerColumn = 0;
  let legendPointerWidth = 1;
  let legendPointerSpans = [];
  const moveBy = (delta) => {
    if (selectableCount === 0) return;
    selected = Math.min(selectableCount - 1, Math.max(0, selected + delta));
    if (selected < offset) offset = selected;
    // Scroll through to the trailing free-space row once the cursor bottoms out.
    const lastVisible = selected === selectableCount - 1 ? rows.length - 1 : selected;
    if (lastVisible >= offset + visibleRows()) offset = lastVisible - visibleRows() + 1;
  };
  const openPreview = () => {
    const row = rows[selected];
    if (row === undefined || row.kind !== "category") return;
    const fullPrompt =
      row.category.id === "system-prompt" && (snapshot.systemPrompt ?? "").length > 0;
    preview = { category: row.category, lines: [], width: -1, fullPrompt };
    previewOffset = 0;
  };
  const renderLegendRow = (row, index, width) => {
    const isSelected = index === selected && row.kind === "category";
    const cursor = isSelected ? fg("accent", "→ ") : "  ";
    const depth = rowDepth(row);
    const indent = "  ".repeat(depth);
    const marker = legendMarker(row);
    const markerColor = row.kind === "free" ? "dim" : categoryColor(row.rootId);
    const label = legendLabel(row);
    const labelColor = isSelected ? "accent" : depth > 0 ? "muted" : "text";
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
  const mapCell = (cell) => {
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
  const legendColumn = (legendWidth) => {
    const visible = rows.slice(offset, offset + visibleRows());
    const lines = [];
    const pointerSpans = [];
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
  const renderLegend = (width) => {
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
  const fullPromptBody = (width) => {
    const wrapWidth = Math.max(10, width - 4);
    const lines = [];
    for (const paragraph of sanitize(snapshot.systemPrompt ?? "").split("\n")) {
      const wrapped = wrapTextWithAnsi(paragraph, wrapWidth);
      for (const line of wrapped.length === 0 ? [""] : wrapped) {
        lines.push(line === "" ? "" : `    ${line}`);
      }
    }
    return lines;
  };
  const previewBody = (category, width) => {
    if (preview?.fullPrompt === true) return fullPromptBody(width);
    const wrapWidth = Math.max(10, width - 4);
    const entries = collectPreviewEntries(category);
    if (entries.length === 0) return [fg("dim", "  no content captured for this category")];
    const lines = [];
    entries.forEach((entry, index) => {
      if (index > 0) lines.push("");
      lines.push(`  ${entryHeader(entry, fg)}`);
      lines.push(...entryContent(entry, wrapWidth, fg));
    });
    return lines;
  };
  const renderPreview = (width) => {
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
  const handleLegendPointer = (index, intent) => {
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
  const handlePreviewDismiss = (intent) => {
    if (intent.kind === "dismiss") preview = undefined;
  };
  const handlePreviewScroll = (intent) => {
    if (intent.kind === "scroll") {
      previewOffset = Math.max(0, previewOffset + intent.delta);
    }
  };
  const publishLegendRegions = (context, width, height) => {
    if (context === undefined) return;
    context.publish({
      id: "context-usage-surface",
      column: 0,
      row: 0,
      width: Math.max(1, width),
      height: Math.max(1, height),
      clickOnly: true,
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
      publishReleaseRegion(context, {
        id: `context-usage-row-${span.index}-click`,
        column: legendPointerColumn,
        row: span.row + 1,
        width: legendPointerWidth,
        height: Math.max(1, span.height),
        clickOnly: true,
        activateOnRelease: true,
        handlePointer: (intent) => handleLegendPointer(span.index, intent),
      });
      publishReleaseRegion(context, {
        id: `context-usage-row-${span.index}`,
        column: legendPointerColumn,
        row: span.row + 1,
        width: legendPointerWidth,
        height: Math.max(1, span.height),
        activateOnRelease: true,
        handlePointer: (intent) => handleLegendPointer(span.index, intent),
      });
    }
  };
  return {
    pointerPolicy: "full",
    render(width, context) {
      const lines = preview === undefined ? renderLegend(width) : renderPreview(width);
      if (preview === undefined) publishLegendRegions(context, width, lines.length);
      else if (context !== undefined) {
        context.publish({
          id: "context-preview",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: Math.max(1, lines.length),
          clickOnly: true,
          handlePointer: handlePreviewDismiss,
        });
        context.publish({
          id: "context-preview-wheel",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: Math.max(1, lines.length),
          wheelOnly: true,
          handlePointer: handlePreviewScroll,
        });
      }
      return clampLines(lines, width);
    },
    handleInput(data) {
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
    invalidate() {
      preview = preview === undefined ? undefined : { ...preview, width: -1 };
    },
  };
}
/** Bracketed entry header: dim datetime, lead breadcrumb cell, dim token count. */
function entryHeader(entry, fg) {
  const cells = [];
  if (entry.timestamp !== undefined) {
    cells.push(fg("dim", `[${formatTimestamp(entry.timestamp)}]`));
  }
  entry.breadcrumb.forEach((cell, index) => {
    const color = index === 0 ? "mdHeading" : "muted";
    cells.push(`${fg("dim", "[")}${fg(color, inline(cell))}${fg("dim", "]")}`);
  });
  cells.push(fg("dim", fmtTokens(entry.tokens)));
  return cells.join(" ");
}
/** Sanitised, wrapped, per-entry-capped content lines under the header. */
function entryContent(entry, wrapWidth, fg) {
  const lines = [];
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
function sanitize(text) {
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
function inline(text) {
  return sanitize(text).replace(/\s+/g, " ").trim();
}
function pad(value) {
  return String(value).padStart(2, "0");
}
/** Entry-header datetime: DD-MM HH:MM:SS local time. */
function formatTimestamp(timestamp) {
  const date = new Date(timestamp);
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
