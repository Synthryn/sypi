/**
 * jardopi-memory/board — the `/memory` board (L10 boardOnEnterStandard).
 *
 * Converts the bare `/memory` and `/memory <query>` forms from a flat
 * `notify`'d text dump into a `SelectList`-backed board: rows are the recent
 * (or search-ranked) notes, Enter resolves a "view" action for the hovered
 * row's full text, and `f` resolves a "forget" action for it — no retyping
 * the id into a second `/memory forget <id>` call. Mirrors the
 * `jardopi-subagents` picker/drilldown split (`createAgentPicker`,
 * `createDrilldown`): a pure row-builder plus a thin `SelectList` wrapper that
 * intercepts one action key and delegates everything else to the list.
 */
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines } from "../../core/index.ts";
import type { MemoryRecord } from "./store.ts";

/** A board row: a stored note, plus its search score when the board is filtered. */
export type MemoryBoardRow = MemoryRecord & { score?: number };

/** One row action the board resolves to (`undefined` = esc/cancel). */
export type MemoryBoardAction = { kind: "view"; id: string } | { kind: "forget"; id: string };

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
};
/** One-line key hint shown under the rows. */
export const BOARD_HINT = "enter view · f forget · esc close";
/** Longest label shown per row before truncation. */
const MAX_LABEL = 60;

/** Flatten whitespace and cap length so a row's label stays one readable line. */
function collapse(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}

/** Board rows from `opList`/`opSearch` output: label = the note, description = score or id. */
export function buildMemoryBoardRows(rows: readonly MemoryBoardRow[]): SelectItem[] {
  return rows.map((row) => ({
    value: row.id,
    label: collapse(row.text),
    description: row.score !== undefined ? `score ${row.score.toFixed(2)}` : row.id,
  }));
}

/**
 * The board component: a `SelectList` (Enter → `view`, Esc → cancel) wrapped
 * so `f` on the hovered row resolves `forget` instead — every other key
 * (arrows, enter, esc) delegates to the list. A key-hint footer trails the rows.
 *
 * `framed` (T-346, centered-overlay boards): the frame draws the key legend
 * on its own bottom rule, so the inner board must not repeat `BOARD_HINT`.
 * Anchored mounts leave it `false` and keep the inline hint.
 */
export function createMemoryBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: MemoryBoardAction | undefined) => void,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "view", id: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      const lines = framed ? [...list.render(width)] : [...list.render(width), BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "f") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: "forget", id: item.value });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
