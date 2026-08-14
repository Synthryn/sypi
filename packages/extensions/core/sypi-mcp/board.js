/**
 * The `/mcp` Convention-A board.
 *
 * Lists configured servers as active, inactive, or failed. The detail panel
 * shows the full tool count, error, or inactive reason without truncation.
 * Enter requests a reconnect. Esc closes the board. Shared board, list-detail,
 * and action components own layout, viewport, and interaction behavior.
 */
import {
  ActionBar,
  BoardShell,
  keyValue,
  legendLine,
  ListDetail,
  span,
} from "@synthryn/sypi-coding-agent/extension-api";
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
  regionIdPrefix: "select-item",
};
const ADD_KEY = "a";
const REMOVE_KEY = "d";
const BOARD_ACTION_KEYS = new Set([ADD_KEY, REMOVE_KEY]);
const MOVE_BINDING = {
  kind: "move",
  capability: "cursor",
  keys: [
    ["\x1b[A", -1],
    ["\x1b[B", 1],
  ],
  keyHint: "↑↓",
  pointers: ["wheel", "hover"],
  pointerHint: "wheel",
  action: "move",
};
const RECONNECT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "reconnect",
};
const ADD_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [[ADD_KEY, 0]],
  keyHint: "a",
  pointers: [],
  pointerHint: "",
  action: "add",
};
const REMOVE_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [[REMOVE_KEY, 0]],
  keyHint: "d",
  pointers: [],
  pointerHint: "",
  action: "remove",
};
const DISMISS_BINDING = {
  kind: "cancel",
  capability: "dismiss",
  keys: [
    ["q", 0],
    ["\x1b", 0],
  ],
  keyHint: "q/esc",
  pointers: [],
  pointerHint: "",
  action: "close",
};
const BOARD_BINDINGS = [
  MOVE_BINDING,
  RECONNECT_BINDING,
  ADD_BINDING,
  REMOVE_BINDING,
  DISMISS_BINDING,
];
const COMPACT_BOARD_BINDINGS = [RECONNECT_BINDING, DISMISS_BINDING];
/** One-line key hint for centered-frame chrome. */
export const BOARD_HINT = legendLine(BOARD_BINDINGS, Number.MAX_SAFE_INTEGER);
function boardLegend(width, fg) {
  const bindings = width >= BOARD_HINT.length ? BOARD_BINDINGS : COMPACT_BOARD_BINDINGS;
  return legendLine(bindings, width, (text) => fg("dim", text));
}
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
/** Plain picker items from board rows — colour lives only in the detail panel. */
function rowsToItems(rows) {
  return rows.map((row) => ({
    value: row.name,
    label: `${statusGlyph(row.status)} ${row.name}`,
    description: `${rowSummary(row)} · ${row.subtitle}`,
  }));
}
/**
 * The `/mcp` board: a responsive server inspector (Esc closes, arrows move)
 * with full selected-server detail and shared add/remove actions.
 */
export function createMcpBoard(deps) {
  const rows = deps.rows;
  const listDetail = new ListDetail({
    items: rowsToItems(rows),
    renderDetail: (selection, context) => {
      const row = rows.find((candidate) => candidate.name === selection.value);
      return row === undefined ? [] : renderRowDetail(row, deps.fg, context.columns);
    },
    maxVisibleRows: BOARD_MAX_VISIBLE,
    listTheme: deps.listTheme,
    listLayout: BOARD_LAYOUT,
    listLegend: false,
    listEmptyState: "  no matching commands",
    detailEmptyState: deps.fg("dim", "no server selected — a add · q/esc close"),
    onSelect: (selection) => {
      deps.done({ kind: "reconnect", name: selection.value });
    },
    onCancel: () => {
      deps.done(undefined);
    },
  });
  const selectedRow = () => {
    const value = listDetail.getSelection()?.value;
    return value === undefined ? undefined : rows.find((row) => row.name === value);
  };
  const actions = new ActionBar({
    actions: [
      { id: "add", value: "add", keys: [ADD_KEY], keyHint: ADD_KEY, label: "add" },
      {
        id: "remove",
        value: "remove",
        keys: [REMOVE_KEY],
        keyHint: REMOVE_KEY,
        label: "remove",
        enabled: (row) => row !== undefined,
      },
    ],
    getState: selectedRow,
    onAction: ({ value, state }) => {
      if (value === "add") {
        deps.done({ kind: "add" });
      } else if (state !== undefined) {
        deps.done({ kind: "remove", name: state.name });
      }
    },
    onCancel: () => deps.done(undefined),
    regionIdPrefix: "mcp-action",
    legend: false,
    theme: {
      action: (text) => deps.fg("dim", text),
      focused: (text) => deps.fg("accent", text),
      disabled: (text) => deps.fg("dim", text),
    },
  });
  const shell = new BoardShell({
    body: listDetail,
    footer: (width, context) => actions.render(width, context),
    ...(deps.framed === true ? {} : { legend: (width) => [boardLegend(width, deps.fg)] }),
    state: rows.length === 0 ? { kind: "empty" } : { kind: "ready" },
    empty: () => [deps.fg("dim", "  no matching commands")],
  });
  let disposed = false;
  const board = {
    pointerPolicy: "full",
    render(width, context) {
      return shell.render(width, context);
    },
    renderViewport(width, height, context) {
      return shell.renderViewport(width, height, context);
    },
    handleInput(data) {
      if (BOARD_ACTION_KEYS.has(data)) actions.handleInput(data);
      else listDetail.handleInput(data);
    },
    invalidate() {
      shell.invalidate();
      actions.invalidate();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      shell.dispose();
      actions.dispose();
    },
  };
  return board;
}
