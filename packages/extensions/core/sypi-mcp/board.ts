/**
 * The `/mcp` Convention-A board.
 *
 * Lists configured servers as active, inactive, or failed. The detail panel
 * shows the full tool count, error, or inactive reason without truncation.
 * Enter requests a reconnect. Esc closes the board. The implementation uses
 * the shared picker with a package-owned detail panel.
 */
import {
  clampLines,
  keyValue,
  legendLine,
  Picker,
  type PickerItem,
  rule,
  span,
  type KeyValueRow,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  type RenderContext,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";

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
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 36,
  regionIdPrefix: "select-item",
};
const BOARD_SEP_WIDTH = 64;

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
  keys: [["a", 0]],
  keyHint: "a",
  pointers: [],
  pointerHint: "",
  action: "add",
} as const;
const REMOVE_BINDING = {
  kind: "activate",
  capability: "commit",
  keys: [["d", 0]],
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
function rowsToItems(rows: readonly McpRow[]): PickerItem<string>[] {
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
  listTheme: SelectListTheme;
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
 * The `/mcp` board: a shared picker of the configured servers (Esc closes,
 * arrows move) with the hovered server's full detail rendered below, and
 * Enter requesting a reconnect of the hovered server.
 */
export function createMcpBoard(deps: McpBoardDeps): Component {
  const rows = deps.rows;
  const picker = new Picker<string>({
    items: rowsToItems(rows),
    maxVisibleRows: BOARD_MAX_VISIBLE,
    theme: deps.listTheme,
    layout: BOARD_LAYOUT,
    legend: false,
    emptyState: "  no matching commands",
    onSelect: (selection): void => {
      deps.done({ kind: "reconnect", name: selection.value });
    },
    onCancel: (): void => {
      deps.done(undefined);
    },
  });

  const selectedRow = (): McpRow | undefined => {
    const value = picker.getSelection()?.value;
    return value === undefined ? undefined : rows.find((row) => row.name === value);
  };

  return {
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      const row = selectedRow();
      const detail =
        row === undefined
          ? [deps.fg("dim", "no server selected — a add · q/esc close")]
          : renderRowDetail(row, deps.fg, width);
      const sep = deps.fg("dim", rule()(Math.min(Math.max(1, width), BOARD_SEP_WIDTH))[0] ?? "");
      const lines = [...picker.render(width, context), sep, ...detail];
      if (deps.framed !== true) lines.push(boardLegend(width, deps.fg));
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      // `a` adds a server (no hovered row needed); `d` removes the hovered one.
      // Everything else (arrows, enter, esc) belongs to the picker.
      if (data === "a") {
        deps.done({ kind: "add" });
        return;
      }
      if (data === "d") {
        const row = selectedRow();
        if (row !== undefined) deps.done({ kind: "remove", name: row.name });
        return;
      }
      picker.handleInput(data);
    },
    invalidate(): void {
      picker.invalidate();
    },
  };
}
