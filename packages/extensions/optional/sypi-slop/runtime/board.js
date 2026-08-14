/**
 * sypi-slop/board — the `/slop` board: a `SelectList` mounted as a centered
 * card, listing flagged items (row = `file:line`, subtitle = evidence + fix).
 * Space toggles selection, `a` selects/clears all, Enter with a selection
 * dispatches those items for fixing (never edits directly); Enter on an
 * unselected list drills into an evidence detail view. Esc dismisses.
 */
import { basename } from "node:path";
import { MultiSelect } from "@synthryn/sypi-coding-agent/extension-api";
const MAX_VISIBLE = 14;
const LAYOUT = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};
/** One-line key hint shown under the list. */
export const SLOP_BOARD_HINT =
  "↑↓/wheel move · space select · click/enter fix/detail · a all · q/esc close";
/** Back-out hint shown under the drill-in detail view. */
export const SLOP_DETAIL_HINT = "enter/click/q/esc back";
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
  const hint = (count) =>
    count > 0
      ? `${count} selected · ↑↓/wheel · space select · click/enter fix/detail · a all · q/esc`
      : SLOP_BOARD_HINT;
  const rows = buildSlopRows(items).flatMap((row, index) => {
    const item = items[index];
    return item === undefined
      ? []
      : [
          {
            value: row.value,
            label: row.label,
            ...(row.description === undefined ? {} : { description: row.description }),
            detail: () => renderSlopDetail(item),
          },
        ];
  });
  const board = new MultiSelect({
    items: rows,
    maxVisibleRows: MAX_VISIBLE,
    layout: LAYOUT,
    theme: listTheme,
    legend: framed ? false : (state) => hint(state.selected.length),
    detailRegionId: "slop-detail",
    rowActivation: "submit",
    onSubmit: (submission) => {
      const selected = new Set(submission.values);
      done({ items: items.filter((item) => selected.has(itemKey(item))) });
    },
    onCancel: () => done(undefined),
  });
  return {
    get pointerPolicy() {
      return board.pointerPolicy;
    },
    inputLayer: board.inputLayer,
    cancelClaim: board.cancelClaim,
    render: (width, context) => board.render(width, context),
    currentHint() {
      return hint(board.getSelectedCount());
    },
    handleInput(data) {
      board.handleInput(data);
    },
    invalidate() {
      board.invalidate();
    },
  };
}
