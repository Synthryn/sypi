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
  type Component,
  keyValue,
  legendLine,
  ListDetail,
  type ListDetailItem,
  type PickerTheme,
  span,
  type KeyValueRow,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

export type McpRowStatus = "active" | "inactive" | "failed";

/** A configured server's transport kind (absent when never classified, e.g. inactive). */
export type McpTransportKind = "stdio" | "http";

/** One board row: a configured server plus its current status + detail text. */
export interface McpRow {
  name: string;
  status: McpRowStatus;
  /** Transport kind, when known (connected/failed servers); a `/mcp` column. */
  transport?: McpTransportKind;
  /** True when the server config opts into the full host env (`inheritEnv`). */
  inheritEnv?: boolean;
  /** One-line summary shown beside the name in the list. */
  subtitle: string;
  /** Full detail text (never truncated) shown in the hovered-row panel. */
  detail: string;
}

/**
 * Board result: Enter reconnects the hovered server, `a` opens the add-server
 * form, `d` requests removal of the hovered server. Esc (undefined) closes.
 */
export type McpBoardAction =
  | { kind: "reconnect"; name: string }
  | { kind: "remove"; name: string }
  | { kind: "add" };

/** nf-fa check / circle-o / times — active / inactive / failed. No emoji. */
const STATUS_GLYPH: Record<McpRowStatus, string> = {
  active: "", // nf-fa-check
  inactive: "", // nf-fa-circle-o
  failed: "", // nf-fa-times
};

const STATUS_COLOR: Record<McpRowStatus, ThemeColor> = {
  active: "success",
  inactive: "muted",
  failed: "error",
};

const STATUS_LABEL: Record<McpRowStatus, string> = {
  active: "active",
  inactive: "inactive",
  failed: "failed",
};

/** Nerd Font status glyph for one row status. */
export function statusGlyph(status: McpRowStatus): string {
  return STATUS_GLYPH[status];
}
/** Maple theme token for one row status. */
export function statusColor(status: McpRowStatus): ThemeColor {
  return STATUS_COLOR[status];
}
/** Short human label for one row status. */
export function statusLabel(status: McpRowStatus): string {
  return STATUS_LABEL[status];
}

const BOARD_MAX_VISIBLE = 10;
// The centered frame gives the list room; a wider name column keeps the
// `name · transport · status` shape legible without squeezing.
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 36,
  regionIdPrefix: "select-item",
} as const;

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
} as const;
const RECONNECT_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["\r", 0]],
  keyHint: "enter",
  pointers: ["click"],
  pointerHint: "click",
  action: "reconnect",
} as const;
const ADD_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [[ADD_KEY, 0]],
  keyHint: "a",
  pointers: [],
  pointerHint: "",
  action: "add",
} as const;
const REMOVE_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [[REMOVE_KEY, 0]],
  keyHint: "d",
  pointers: [],
  pointerHint: "",
  action: "remove",
} as const;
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
} as const;
const BOARD_BINDINGS = [
  MOVE_BINDING,
  RECONNECT_BINDING,
  ADD_BINDING,
  REMOVE_BINDING,
  DISMISS_BINDING,
] as const satisfies Parameters<typeof legendLine>[0];
const COMPACT_BOARD_BINDINGS = [RECONNECT_BINDING, DISMISS_BINDING] as const satisfies Parameters<
  typeof legendLine
>[0];

/** One-line key hint for centered-frame chrome. */
export const BOARD_HINT = legendLine(BOARD_BINDINGS, Number.MAX_SAFE_INTEGER);

function boardLegend(width: number, fg: Fg): string {
  const bindings = width >= BOARD_HINT.length ? BOARD_BINDINGS : COMPACT_BOARD_BINDINGS;
  return legendLine(bindings, width, (text) => fg("dim", text));
}

/**
 * The secondary column beside the name: `<transport> · <status>` (transport
 * dropped when unknown), and the env grant when the server inherits the full
 * host env — a silent credential exposure otherwise invisible on the board.
 */
function rowSummary(row: McpRow): string {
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
function renderRowDetail(row: McpRow, fg: Fg, width: number): string[] {
  const color = statusColor(row.status);
  const rows: KeyValueRow[] = [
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
function rowsToItems(rows: readonly McpRow[]): ListDetailItem<string>[] {
  return rows.map((row) => ({
    value: row.name,
    label: `${statusGlyph(row.status)} ${row.name}`,
    description: `${rowSummary(row)} · ${row.subtitle}`,
  }));
}

/** What the board needs from the caller — all seams, so it tests headless. */
export interface McpBoardDeps {
  rows: readonly McpRow[];
  fg: Fg;
  listTheme: PickerTheme;
  /** Close the board (esc) or resolve a reconnect request (enter). */
  done: (result: McpBoardAction | undefined) => void;
  /**
   * Mounted inside the centered-overlay frame, which draws the key legend on its
   * bottom rule: suppress the in-body hint to avoid a duplicate. Default false
   * (a standalone/anchored mount keeps its own footer).
   */
  framed?: boolean;
}

/**
 * The `/mcp` board: a responsive server inspector (Esc closes, arrows move)
 * with full selected-server detail and shared add/remove actions.
 */
export function createMcpBoard(deps: McpBoardDeps): Component {
  const rows = deps.rows;
  const listDetail = new ListDetail<string>({
    items: rowsToItems(rows),
    renderDetail: (selection, context): readonly string[] => {
      const row = rows.find((candidate) => candidate.name === selection.value);
      return row === undefined ? [] : renderRowDetail(row, deps.fg, context.columns);
    },
    maxVisibleRows: BOARD_MAX_VISIBLE,
    listTheme: deps.listTheme,
    listLayout: BOARD_LAYOUT,
    listLegend: false,
    listEmptyState: "  no matching commands",
    detailEmptyState: deps.fg("dim", "no server selected — a add · q/esc close"),
    onSelect: (selection): void => {
      deps.done({ kind: "reconnect", name: selection.value });
    },
    onCancel: (): void => {
      deps.done(undefined);
    },
  });

  const selectedRow = (): McpRow | undefined => {
    const value = listDetail.getSelection()?.value;
    return value === undefined ? undefined : rows.find((row) => row.name === value);
  };

  const actions = new ActionBar<"add" | "remove", McpRow | undefined>({
    actions: [
      { id: "add", value: "add", keys: [ADD_KEY], keyHint: ADD_KEY, label: "add" },
      {
        id: "remove",
        value: "remove",
        keys: [REMOVE_KEY],
        keyHint: REMOVE_KEY,
        label: "remove",
        enabled: (row): boolean => row !== undefined,
      },
    ],
    getState: selectedRow,
    onAction: ({ value, state }): void => {
      if (value === "add") {
        deps.done({ kind: "add" });
      } else if (state !== undefined) {
        deps.done({ kind: "remove", name: state.name });
      }
    },
    onCancel: (): void => deps.done(undefined),
    regionIdPrefix: "mcp-action",
    legend: false,
    theme: {
      action: (text): string => deps.fg("dim", text),
      focused: (text): string => deps.fg("accent", text),
      disabled: (text): string => deps.fg("dim", text),
    },
  });

  const shell = new BoardShell({
    body: listDetail,
    footer: (width, context): string[] => actions.render(width, context),
    ...(deps.framed === true
      ? {}
      : { legend: (width: number): string[] => [boardLegend(width, deps.fg)] }),
    state: rows.length === 0 ? { kind: "empty" } : { kind: "ready" },
    empty: (): string[] => [deps.fg("dim", "  no matching commands")],
  });

  let disposed = false;
  const board: Component = {
    pointerPolicy: "full",
    render(width, context): string[] {
      return shell.render(width, context);
    },
    renderViewport(width, height, context): string[] {
      return shell.renderViewport(width, height, context);
    },
    handleInput(data: string): void {
      if (BOARD_ACTION_KEYS.has(data)) actions.handleInput(data);
      else listDetail.handleInput(data);
    },
    invalidate(): void {
      shell.invalidate();
      actions.invalidate();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      shell.dispose();
      actions.dispose();
    },
  };
  return board;
}
