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
import { clampLines, rule, type ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";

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
};
const BOARD_SEP_WIDTH = 64;
/** One-line key hint (the centered frame's footer legend, or the in-body row). */
export const BOARD_HINT = "enter reconnect · a add · d remove · q/esc close";

/** The secondary column beside the name: `<transport> · <status>` (transport dropped when unknown). */
export function rowSummary(row: McpRow): string {
  return row.transport === undefined
    ? statusLabel(row.status)
    : `${row.transport} · ${statusLabel(row.status)}`;
}

/** One label/value line of the detail pane; the label is always dim. */
interface DetailRow {
  readonly label: string;
  readonly value: string;
  readonly valueColor: ThemeColor;
}

/** Word-wrap `text` to `width` columns, hard-splitting any over-long token. */
function wrapValue(text: string, width: number): string[] {
  const words = text
    .trim()
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return [""];
  const wrapped: string[] = [];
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
    const pieces: string[] = [];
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
function renderDetailRows(
  rows: readonly DetailRow[],
  fg: Fg,
  gap: number,
  width: number,
): string[] {
  const labelColumn = Math.max(1, ...rows.map((row) => row.label.length));
  const valueColumn = width - labelColumn - gap;
  const lines: string[] = [];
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
export function renderRowDetail(row: McpRow, fg: Fg, width: number): string[] {
  const color = statusColor(row.status);
  const rows: DetailRow[] = [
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
export function rowsToItems(rows: readonly McpRow[]): SelectItem[] {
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
 * The `/mcp` board: a `SelectList` of the configured servers (Esc closes,
 * arrows move) with the hovered server's full detail rendered below, and
 * Enter requesting a reconnect of the hovered server.
 */
export function createMcpBoard(deps: McpBoardDeps): Component {
  const rows = deps.rows;
  const list = new SelectList(rowsToItems(rows), BOARD_MAX_VISIBLE, deps.listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => {
    deps.done({ kind: "reconnect", name: item.value });
  };
  list.onCancel = (): void => {
    deps.done(undefined);
  };

  const selectedRow = (): McpRow | undefined => {
    const value = list.getSelectedItem()?.value;
    return value === undefined ? undefined : rows.find((row) => row.name === value);
  };

  return {
    render(width: number): string[] {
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
    handleInput(data: string): void {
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
    invalidate(): void {
      list.invalidate();
    },
  };
}
