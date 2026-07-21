/**
 * jardopi-mcp/board — the `/mcp` Convention-A board.
 *
 * One row per configured server (active / inactive / failed), a status glyph
 * per row, and a hovered-row detail panel showing the full tool count / error
 * / inactive reason (never truncated). Enter drills in by requesting a
 * reconnect of the hovered server; Esc closes. Mirrors
 * `jardopi-subagents/drilldown.ts`'s shape (SelectList + detail panel below),
 * but scoped locally — no cross-extension import (L1).
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines, rule } from "../../core/index.ts";

/** Paint one theme token onto text (real: `theme.fg`; test: a marker fn). */
export type Fg = (color: ThemeColor, text: string) => string;

export type McpRowStatus = "active" | "inactive" | "failed";

/** One board row: a configured server plus its current status + detail text. */
export interface McpRow {
  name: string;
  status: McpRowStatus;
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
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 24,
};
const BOARD_SEP_WIDTH = 48;
/** One-line key hint under the detail panel. */
export const BOARD_HINT = "enter reconnect · a add · d remove · esc close";

/** The hovered row's detail panel: coloured status head + full detail text. */
export function renderRowDetail(row: McpRow, fg: Fg): string[] {
  const color = statusColor(row.status);
  const head = `${fg(color, statusGlyph(row.status))} ${fg(color, row.name)}  ${fg(
    "dim",
    statusLabel(row.status),
  )}`;
  return [head, fg("dim", row.detail)];
}

/** Plain (uncoloured) `SelectItem`s from board rows — colour lives only in the detail panel. */
export function rowsToItems(rows: readonly McpRow[]): SelectItem[] {
  return rows.map((row) => ({
    value: row.name,
    label: `${statusGlyph(row.status)} ${row.name}`,
    description: row.subtitle,
  }));
}

/** What the board needs from the caller — all seams, so it tests headless. */
export interface McpBoardDeps {
  rows: readonly McpRow[];
  fg: Fg;
  listTheme: SelectListTheme;
  /** Close the board (esc) or resolve a reconnect request (enter). */
  done: (result: McpBoardAction | undefined) => void;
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
        row === undefined ? [deps.fg("dim", "no server selected")] : renderRowDetail(row, deps.fg);
      const sep = deps.fg("dim", rule()(Math.min(Math.max(1, width), BOARD_SEP_WIDTH))[0] ?? "");
      return clampLines([...list.render(width), sep, ...detail, deps.fg("dim", BOARD_HINT)], width);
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
