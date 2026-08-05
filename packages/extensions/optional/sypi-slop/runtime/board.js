/**
 * sypi-slop/board — the `/slop` board: a `SelectList` mounted as a centered
 * card, listing flagged items (row = `file:line`, subtitle = rule + fix).
 * Space toggles selection, `a` selects/clears all, Enter with a selection
 * dispatches those items for fixing (never edits directly); Enter on an
 * unselected list drills into a diff-like detail view. Esc dismisses.
 */
import { basename } from "node:path";
import { SelectList } from "@synthryn/sypi-tui";
import { clampLines } from "@synthryn/sypi-coding-agent/extension-api";
const MAX_VISIBLE = 14;
const LAYOUT = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
/** One-line key hint shown under the list. */
export const SLOP_BOARD_HINT = "space select · a all · enter fix/detail · q/esc close";
/** Back-out hint shown under the drill-in detail view. */
export const SLOP_DETAIL_HINT = "enter/q/esc back";
/** Board rows: value = `file:line`, label = `basename:line`, subtitle = rule + fix. */
export function buildSlopRows(items) {
  return items.map((item) => {
    const fixHint = item.fix.split("\n", 1)[0] ?? "";
    return {
      value: `${item.file}:${item.line}`,
      label: `${basename(item.file)}:${item.line}`,
      description: fixHint === "" ? item.ruleName : `${item.ruleName} — ${fixHint}`,
    };
  });
}
/** Plain-text readout for non-UI / subagent contexts (the board fallback). */
export function renderSlopText(items) {
  if (items.length === 0) return "slop: no items flagged";
  const lines = items.map((item) => `${item.file}:${item.line}  ${item.ruleName}`);
  return `slop: ${items.length} flagged\n${lines.join("\n")}`;
}
/** Diff-like readout of one flagged item — its snippet marked for removal. */
export function renderSlopDetail(item) {
  const lines = [`${item.file}:${item.line}`, `rule  ${item.ruleName}`, ""];
  for (const snippetLine of item.snippet.split("\n")) lines.push(`- ${snippetLine}`);
  const fixLines = item.fix.split("\n").filter((fixLine) => fixLine.trim() !== "");
  if (fixLines.length > 0) {
    lines.push("");
    lines.push(`fix   ${fixLines[0] ?? ""}`);
    for (const fixLine of fixLines.slice(1)) lines.push(`      ${fixLine}`);
  }
  lines.push("", SLOP_DETAIL_HINT);
  return lines;
}
/**
 * The board component. Space toggles a row's selection, `a` selects/clears
 * all; Enter dispatches the selection (or drills in with none selected).
 * When `framed`, the frame owns the key legend, so the inline footer is dropped.
 */
export function createSlopBoard(items, listTheme, done, framed = false) {
  const selected = new Set();
  let mode = "list";
  let hover = 0;
  const buildList = () => {
    const rows = buildSlopRows(items).map((row) => ({
      ...row,
      label: `${selected.has(row.value) ? "[x]" : "[ ]"} ${row.label}`,
    }));
    const built = new SelectList(rows, MAX_VISIBLE, listTheme, LAYOUT);
    built.setSelectedIndex(hover);
    built.onSelectionChange = (item) => {
      const index = rows.findIndex((row) => row.value === item.value);
      if (index >= 0) hover = index;
    };
    built.onSelect = () => {
      if (selected.size > 0) {
        done({ items: items.filter((item) => selected.has(`${item.file}:${item.line}`)) });
        return;
      }
      mode = "detail";
      built.invalidate();
    };
    built.onCancel = () => {
      done(undefined);
    };
    return built;
  };
  let list = buildList();
  const rebuild = () => {
    list = buildList();
    list.invalidate();
  };
  const hint = () =>
    selected.size > 0 ? `${SLOP_BOARD_HINT} · ${selected.size} selected` : SLOP_BOARD_HINT;
  return {
    render(width) {
      const item = items[hover];
      if (mode === "detail" && item !== undefined) {
        return clampLines(renderSlopDetail(item), width);
      }
      const lines = framed ? [...list.render(width)] : [...list.render(width), hint()];
      return clampLines(lines, width);
    },
    currentHint() {
      return hint();
    },
    handleInput(data) {
      if (mode === "detail") {
        if (data === "\r" || data === "\n" || data === "\x1b") {
          mode = "list";
          list.invalidate();
        }
        return;
      }
      if (data === " ") {
        const current = list.getSelectedItem();
        if (current !== null) {
          if (selected.has(current.value)) selected.delete(current.value);
          else selected.add(current.value);
          rebuild();
        }
        return;
      }
      if (data === "a") {
        if (selected.size === items.length) selected.clear();
        else for (const row of items) selected.add(`${row.file}:${row.line}`);
        rebuild();
        return;
      }
      list.handleInput(data);
    },
    invalidate() {
      list.invalidate();
    },
  };
}
