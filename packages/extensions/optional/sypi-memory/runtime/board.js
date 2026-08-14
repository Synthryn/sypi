import {
  ActionBar,
  BoardShell,
  clampLines,
  Picker,
} from "@synthryn/sypi-coding-agent/extension-api";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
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
export const ADD_MEMORY_ITEM = {
  value: ADD_MEMORY_VALUE,
  label: "add memory",
  description: "save a note",
};
/** Flatten whitespace and cap length so a row's label stays one readable line. */
function collapse(text) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}
/** Board rows from `opList`/`opSearch` output: label = the note, description = score or id. */
export function buildMemoryBoardRows(rows) {
  return rows.map((row) => ({
    value: row.id,
    label: collapse(row.text),
    description: row.score !== undefined ? `score ${row.score.toFixed(2)}` : row.id,
  }));
}
/** Add the user-authored action after the stored rows. */
export function buildMemoryBoardItems(rows) {
  return [...buildMemoryBoardRows(rows), ADD_MEMORY_ITEM];
}
/**
 * `framed` (centered-overlay boards): the frame draws the key legend on its
 * own bottom rule, so the inner board must not repeat `BOARD_HINT`. Anchored
 * mounts leave it `false` and keep the inline hint.
 */
export function createMemoryBoard(items, listTheme, done, framed = false, emptyMessage) {
  const picker = new Picker({
    items,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelect: ({ value }) => {
      done(value === ADD_MEMORY_VALUE ? { kind: "add" } : { kind: "view", id: value });
    },
    onCancel: () => done(undefined),
  });
  const actions = new ActionBar({
    actions: [
      {
        id: "forget",
        value: "forget",
        keys: ["f"],
        keyHint: "f",
        label: "forget selected",
        enabled: (value) => value !== undefined,
      },
    ],
    getState: () => {
      const value = picker.getSelection()?.value;
      return value === undefined || value === ADD_MEMORY_VALUE ? undefined : value;
    },
    onAction: ({ state }) => {
      if (state !== undefined) done({ kind: "forget", id: state });
    },
    onCancel: () => done(undefined),
    regionIdPrefix: "memory-action",
    legend: false,
    theme: {
      action: (text) => text,
      focused: (text) => text,
      disabled: (text) => text,
    },
  });
  const body = {
    cancelClaim: picker.cancelClaim,
    inputLayer: picker.inputLayer,
    pointerPolicy: picker.pointerPolicy,
    render(width, context) {
      return emptyMessage === undefined
        ? picker.render(width, context)
        : [emptyMessage, "", ...picker.render(width, context?.offset(2))];
    },
    renderViewport(width, rows, context) {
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
    handleInput: (data) => picker.handleInput(data),
    invalidate: () => picker.invalidate(),
  };
  const shell = new BoardShell({
    body,
    footer: (width, context) => actions.render(width, context),
    ...(framed ? {} : { legend: () => [BOARD_HINT] }),
    childOwnership: "borrowed",
  });
  const handleInput = (data) => {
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
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  return {
    cancelClaim: picker.cancelClaim,
    inputLayer,
    pointerPolicy: "full",
    render: (width, context) => clampLines(shell.render(width, context), width),
    renderViewport: (width, rows, context) =>
      clampLines(shell.renderViewport(width, rows, context), width),
    handleInput,
    invalidate() {
      shell.invalidate();
      actions.invalidate();
    },
    dispose() {
      shell.dispose();
      actions.dispose();
    },
  };
}
