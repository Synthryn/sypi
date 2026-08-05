/**
 * sypi-mcp/board — the `/mcp` Convention-A board.
 *
 * One row per configured server (active / inactive / failed), a status glyph
 * per row, and a hovered-row detail panel showing the full tool count / error
 * / inactive reason (wrapped, never truncated). Enter drills in by requesting a
 * reconnect of the hovered server; Esc closes. Mirrors
 * `sypi-subagents/drilldown.ts`'s shape (SelectList + detail panel below),
 * but scoped locally — no cross-extension import.
 */
import { clampLines, rule } from "@synthryn/sypi-coding-agent/extension-api";
import { SelectList, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
/** nf-fa check / circle-o / times — active / inactive / failed. No emoji. */
const STATUS_GLYPH = {
  active: "", // nf-fa-check
  inactive: "", // nf-fa-circle-o
  failed: "", // nf-fa-times
};
const STATUS_COLOR = {
  active: "success",
  inactive: "muted",
  failed: "error",
};
const STATUS_LABEL = {
  active: "active",
  inactive: "inactive",
  failed: "failed",
};
/** Nerd Font status glyph for one row status. */
export function statusGlyph(status) {
  return STATUS_GLYPH[status];
}
/** Maple theme token for one row status. */
export function statusColor(status) {
  return STATUS_COLOR[status];
}
/** Short human label for one row status. */
export function statusLabel(status) {
  return STATUS_LABEL[status];
}
const BOARD_MAX_VISIBLE = 10;
// The centered frame gives the list room; a wider name column keeps the
// `name · transport · status` shape legible without squeezing.
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 36,
};
const BOARD_SEP_WIDTH = 64;
/** One-line key hint (the centered frame's footer legend, or the in-body row). */
export const BOARD_HINT = "enter reconnect · a add · d remove · q/esc close";
/** The secondary column beside the name: `<transport> · <status>` (transport dropped when unknown). */
export function rowSummary(row) {
  return row.transport === undefined
    ? statusLabel(row.status)
    : `${row.transport} · ${statusLabel(row.status)}`;
}
/** Word-wrap `text` to `width` columns, hard-splitting any over-long token. */
function wrapValue(text, width) {
  const words = text
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [""];
  const wrapped = [];
  let line = "";
  for (const word of words) {
    if (line !== "" && visibleWidth(`${line} ${word}`) > width) {
      wrapped.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  if (line !== "") wrapped.push(line);
  return wrapped.flatMap((wrappedLine) => {
    if (visibleWidth(wrappedLine) <= width) return [wrappedLine];
    const pieces = [];
    let remaining = wrappedLine;
    while (remaining !== "") {
      const piece = truncateToWidth(remaining, width, "");
      if (piece === "") break;
      pieces.push(piece);
      remaining = remaining.slice(piece.length);
    }
    return pieces;
  });
}
/**
 * Aligned label/value rows for the hovered-row panel: a fixed label column
 * (widest label wins) with the value wrapped in the remaining width, exactly
 * the `keyValue` shape the panel needs — scoped locally, no core import.
 */
function renderDetailRows(rows, fg, gap, width) {
  const labelColumn = Math.max(1, ...rows.map((row) => row.label.length));
  const valueColumn = width - labelColumn - gap;
  const lines = [];
  for (const row of rows) {
    const label = fg("dim", row.label);
    const wrapped = wrapValue(row.value, Math.max(1, valueColumn));
    if (valueColumn < 8) {
      lines.push(label);
      for (const line of wrapped) lines.push(`  ${fg(row.valueColor, line)}`);
      continue;
    }
    const hanging = " ".repeat(labelColumn + gap);
    wrapped.forEach((line, index) => {
      lines.push(
        index === 0
          ? `${label}${" ".repeat(labelColumn - row.label.length + gap)}${fg(row.valueColor, line)}`
          : `${hanging}${fg(row.valueColor, line)}`,
      );
    });
  }
  return lines;
}
/**
 * The hovered row's detail panel: a coloured name head, then a label/value
 * pane (status · transport · detail) that uses the frame's width — the wide
 * `name · transport · status` columns the centered `/mcp` board earns.
 */
export function renderRowDetail(row, fg, width) {
  const color = statusColor(row.status);
  const rows = [
    {
      label: "status",
      value: `${statusGlyph(row.status)} ${statusLabel(row.status)}`,
      valueColor: color,
    },
  ];
  if (row.transport !== undefined) {
    rows.push({ label: "transport", value: row.transport, valueColor: "dim" });
  }
  rows.push({ label: "detail", value: row.detail, valueColor: "dim" });
  const head = fg(color, `${statusGlyph(row.status)} ${row.name}`);
  return [head, ...renderDetailRows(rows, fg, 2, width)];
}
/** Plain (uncoloured) `SelectItem`s from board rows — colour lives only in the detail panel. */
export function rowsToItems(rows) {
  return rows.map((row) => ({
    value: row.name,
    label: `${statusGlyph(row.status)} ${row.name}`,
    description: `${rowSummary(row)} · ${row.subtitle}`,
  }));
}
/**
 * The `/mcp` board: a `SelectList` of the configured servers (Esc closes,
 * arrows move) with the hovered server's full detail rendered below, and
 * Enter requesting a reconnect of the hovered server.
 */
export function createMcpBoard(deps) {
  const rows = deps.rows;
  const list = new SelectList(rowsToItems(rows), BOARD_MAX_VISIBLE, deps.listTheme, BOARD_LAYOUT);
  list.onSelect = (item) => {
    deps.done({ kind: "reconnect", name: item.value });
  };
  list.onCancel = () => {
    deps.done(undefined);
  };
  const selectedRow = () => {
    const value = list.getSelectedItem()?.value;
    return value === undefined ? undefined : rows.find((row) => row.name === value);
  };
  return {
    render(width) {
      const row = selectedRow();
      const detail =
        row === undefined
          ? [deps.fg("dim", "no server selected — a add · q/esc close")]
          : renderRowDetail(row, deps.fg, width);
      const sep = deps.fg("dim", rule()(Math.min(Math.max(1, width), BOARD_SEP_WIDTH))[0] ?? "");
      const lines = [...list.render(width), sep, ...detail];
      if (deps.framed !== true) lines.push(deps.fg("dim", BOARD_HINT));
      return clampLines(lines, width);
    },
    handleInput(data) {
      // `a` adds a server (no hovered row needed); `d` removes the hovered one.
      // Everything else (arrows, enter, esc) belongs to the list.
      if (data === "a") {
        deps.done({ kind: "add" });
        return;
      }
      if (data === "d") {
        const row = selectedRow();
        if (row !== undefined) deps.done({ kind: "remove", name: row.name });
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
