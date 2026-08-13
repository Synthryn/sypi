/**
 * sypi-slop/board — the `/slop` board: a `SelectList` mounted as a centered
 * card, listing flagged items (row = `file:line`, subtitle = evidence + fix).
 * Space toggles selection, `a` selects/clears all, Enter with a selection
 * dispatches those items for fixing (never edits directly); Enter on an
 * unselected list drills into an evidence detail view. Esc dismisses.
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
export const SLOP_BOARD_HINT = "space select · a all · enter review/fix · q/esc close";
/** Back-out hint shown under the drill-in detail view. */
export const SLOP_DETAIL_HINT = "enter/q/esc back";
function itemKey(item) {
  return `${item.file}:${item.line}:${item.ruleId}`;
}
/** Board rows use rule identity so two findings on one line remain independent. */
export function buildSlopRows(items) {
  return items.map((item) => {
    const fixHint = item.fix.split("\n", 1)[0] ?? "";
    return {
      value: itemKey(item),
      label: `${basename(item.file)}:${item.line}`,
      description:
        fixHint === ""
          ? `${item.confidence} · ${item.ruleName}`
          : `${item.confidence} · ${item.ruleName} — ${fixHint}`,
    };
  });
}
/** Plain-text readout for non-UI / subagent contexts (the board fallback). */
export function renderSlopText(items) {
  if (items.length === 0) return "slop: no items flagged";
  const lines = items.map(
    (item) => `${item.file}:${item.line}  [${item.confidence} ${item.ruleId}] ${item.ruleName}`,
  );
  return `slop: ${items.length} flagged\n${lines.join("\n")}`;
}
/** Evidence-first readout of one candidate; it does not presume the fix is valid. */
export function renderSlopDetail(item) {
  const lines = [
    `${item.file}:${item.line}`,
    `rule     ${item.ruleId} · ${item.ruleName}`,
    `signal   ${item.confidence} · ${item.evidence}`,
    `matches  ${item.occurrences}`,
    "",
  ];
  for (const sample of item.samples) {
    lines.push(`line ${sample.line}  ${sample.snippet}`);
  }
  if (item.occurrences > item.samples.length) {
    lines.push(`          … ${item.occurrences - item.samples.length} more match(es)`);
  }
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
        done({ items: items.filter((item) => selected.has(itemKey(item))) });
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
        if (data === "\r" || data === "\n" || data === "\x1b" || data === "q") {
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
        else for (const row of items) selected.add(itemKey(row));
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
