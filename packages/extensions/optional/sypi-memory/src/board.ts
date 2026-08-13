/**
 * sypi-memory/board: the `/memory` board.
 *
 * `/memory` and `/memory <query>` render a `SelectList`-backed board. Rows show
 * recent or search-ranked notes, with an add action at the bottom. Enter
 * resolves `view` for a selected note or `add` for the action. `f` resolves
 * `forget` without retyping the ID.
 */
import {
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  SelectList,
} from "@synthryn/sypi-tui";

import { clampLines } from "@synthryn/sypi-coding-agent/extension-api";
import type { MemoryRecord } from "./store.ts";

/** A board row: a stored note, plus its search score when the board is filtered. */
export type MemoryBoardRow = MemoryRecord & { score?: number };

/** One row action the board resolves to (`undefined` = esc/cancel). */
export type MemoryBoardAction =
  | { kind: "view"; id: string }
  | { kind: "forget"; id: string }
  | { kind: "add" };

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
};
/** One-line key hint shown under the rows. */
export const BOARD_HINT = "↑↓/wheel move · enter/click view · a add · f forget · q/esc close";
/** Longest label shown per row before truncation. */
const MAX_LABEL = 60;
/** Sentinel used by the board-only add action. */
export const ADD_MEMORY_VALUE = "__sypi_memory_add__";
/** Selectable board row for saving a user-authored note. */
export const ADD_MEMORY_ITEM: SelectItem = {
  value: ADD_MEMORY_VALUE,
  label: "add memory",
  description: "save a note",
};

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

/** Add the user-authored action after the stored rows. */
export function buildMemoryBoardItems(rows: readonly MemoryBoardRow[]): SelectItem[] {
  return [...buildMemoryBoardRows(rows), ADD_MEMORY_ITEM];
}

/**
 * `framed` (centered-overlay boards): the frame draws the key legend on its
 * own bottom rule, so the inner board must not repeat `BOARD_HINT`. Anchored
 * mounts leave it `false` and keep the inline hint.
 */
export function createMemoryBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: MemoryBoardAction | undefined) => void,
  framed: boolean = false,
  emptyMessage?: string,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => {
    done(item.value === ADD_MEMORY_VALUE ? { kind: "add" } : { kind: "view", id: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    pointerPolicy: "full",
    render(width: number, context?: RenderContext): string[] {
      const body =
        emptyMessage === undefined
          ? list.render(width, context)
          : [emptyMessage, "", ...list.render(width, context?.offset(2))];
      const lines = framed ? [...body] : [...body, BOARD_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "a") {
        done({ kind: "add" });
        return;
      }
      if (data === "f") {
        const item = list.getSelectedItem();
        if (item !== null && item.value !== ADD_MEMORY_VALUE) {
          done({ kind: "forget", id: item.value });
        }
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
