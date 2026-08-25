/**
 * sypi-memory/board: the `/memory` board.
 *
 * `/memory` and `/memory <query>` render a shared picker board. Rows show
 * recent or search-ranked notes, with an add action at the bottom. Enter
 * resolves `view` for a selected note or `add` for the action. `f` resolves
 * `forget` without retyping the ID.
 */
import type {
  Component,
  RenderContext,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
  TuiInputLayer,
} from "@synthryn/sypi-tui";

import {
  ActionBar,
  BoardShell,
  clampLines,
  Picker,
} from "@synthryn/sypi-coding-agent/extension-api";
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
  regionIdPrefix: "select-item",
};
/** One-line key hint shown under the rows. */
export const BOARD_HINT =
  "↑↓/wheel move · enter/click view · a/click add · f/click forget · q/esc close";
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
  const picker = new Picker<string>({
    items,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelect: ({ value }): void => {
      done(value === ADD_MEMORY_VALUE ? { kind: "add" } : { kind: "view", id: value });
    },
    onCancel: (): void => done(undefined),
  });
  const actions = new ActionBar<"forget", string | undefined>({
    actions: [
      {
        id: "forget",
        value: "forget",
        keys: ["f"],
        keyHint: "f",
        label: "forget selected",
        enabled: (value): boolean => value !== undefined,
      },
    ],
    getState: (): string | undefined => {
      const value = picker.getSelection()?.value;
      return value === undefined || value === ADD_MEMORY_VALUE ? undefined : value;
    },
    onAction: ({ state }): void => {
      if (state !== undefined) done({ kind: "forget", id: state });
    },
    onCancel: (): void => done(undefined),
    regionIdPrefix: "memory-action",
    legend: false,
    theme: {
      action: (text): string => text,
      focused: (text): string => text,
      disabled: (text): string => text,
    },
  });
  const body: Component = {
    cancelClaim: picker.cancelClaim,
    inputLayer: picker.inputLayer,
    pointerPolicy: picker.pointerPolicy,
    render(width: number, context?: RenderContext): string[] {
      return emptyMessage === undefined
        ? picker.render(width, context)
        : [emptyMessage, "", ...picker.render(width, context?.offset(2))];
    },
    renderViewport(width: number, rows: number, context?: RenderContext): string[] {
      const visibleRows = Math.max(0, Math.floor(rows));
      if (emptyMessage === undefined) return picker.renderViewport(width, visibleRows, context);
      const headerRows = Math.min(2, visibleRows);
      if (headerRows < 2) return [emptyMessage].slice(0, headerRows);
      return [
        emptyMessage,
        "",
        ...picker.renderViewport(width, visibleRows - 2, context?.offset(2)),
      ];
    },
    handleInput: (data): void => picker.handleInput(data),
    invalidate: (): void => picker.invalidate(),
  };
  const shell = new BoardShell({
    body,
    footer: (width, context): string[] => actions.render(width, context),
    ...(framed ? {} : { legend: (): string[] => [BOARD_HINT] }),
    childOwnership: "borrowed",
  });
  const handleInput = (data: string): void => {
    if (data === "a") {
      done({ kind: "add" });
      return;
    }
    if (data === "f") {
      actions.handleInput(data);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context): string[] => clampLines(shell.render(width, context), width),
    renderViewport: (width, rows, context): string[] =>
      clampLines(shell.renderViewport(width, rows, context), width),
    handleInput,
    invalidate(): void {
      shell.invalidate();
      actions.invalidate();
    },
    dispose(): void {
      shell.dispose();
      actions.dispose();
    },
  };
}
