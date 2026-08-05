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
import { clampLines, keyValue, rule, span } from "@synthryn/sypi-coding-agent/extension-api";
import { SelectList } from "@synthryn/sypi-tui";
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
/**
 * The secondary column beside the name: `<transport> · <status>` (transport
 * dropped when unknown), and the env grant when the server inherits the full
 * host env — a silent credential exposure otherwise invisible on the board.
 */
function rowSummary(row) {
  const base =
    row.transport === undefined
      ? statusLabel(row.status)
      : `${row.transport} · ${statusLabel(row.status)}`;
  return row.inheritEnv === true ? `${base} · inherits host env` : base;
}
/**
 * The hovered row's detail panel: a coloured name head, then a label/value
 * pane (status · transport · detail) that uses the frame's width — the wide
 * `name · transport · status` columns the centered `/mcp` board earns.
 */
function renderRowDetail(row, fg, width) {
  const color = statusColor(row.status);
  const rows = [
    {
      label: span("dim", "status"),
      value: span(color, `${statusGlyph(row.status)} ${statusLabel(row.status)}`),
    },
  ];
  if (row.transport !== undefined) {
    rows.push({ label: span("dim", "transport"), value: span("dim", row.transport) });
  }
  if (row.inheritEnv === true) {
    rows.push({ label: span("dim", "env"), value: span("warning", "inherits host env") });
  }
  rows.push({ label: span("dim", "detail"), value: span("dim", row.detail) });
  const head = fg(color, `${statusGlyph(row.status)} ${row.name}`);
  return [head, ...keyValue(rows, fg, { gap: 2 })(width)];
}
/** Plain (uncoloured) `SelectItem`s from board rows — colour lives only in the detail panel. */
function rowsToItems(rows) {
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
