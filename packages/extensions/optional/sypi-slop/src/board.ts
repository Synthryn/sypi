/**
 * sypi-slop/board — the `/slop` board: a `SelectList` mounted as a centered
 * card, listing flagged items (row = `file:line`, subtitle = evidence + fix).
 * Space toggles selection, `a` selects/clears all, Enter with a selection
 * dispatches those items for fixing (never edits directly); Enter on an
 * unselected list drills into an evidence detail view. Esc dismisses.
 */
import { basename } from "node:path";
import {
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  SelectList,
} from "@synthryn/sypi-tui";

import { clampLines } from "@synthryn/sypi-coding-agent/extension-api";

const MAX_VISIBLE = 14;
const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};

/** One flagged item as the board renders it. */
export interface BoardItem {
  file: string;
  line: number;
  ruleId: string;
  ruleName: string;
  confidence: "high" | "medium";
  occurrences: number;
  evidence: string;
  samples: readonly { readonly line: number; readonly snippet: string }[];
  fix: string;
}

/**
 * The board's outcome: a fix request carrying the picked items, or `undefined`
 * when the board was dismissed without dispatching a fix.
 */
export interface SlopFixRequest {
  items: readonly BoardItem[];
}
export type SlopBoardResult = SlopFixRequest | undefined;

/** One-line key hint shown under the list. */
export const SLOP_BOARD_HINT =
  "↑↓/wheel move · space select · click/enter fix/detail · a all · q/esc close";

/** Back-out hint shown under the drill-in detail view. */
export const SLOP_DETAIL_HINT = "enter/click/q/esc back";

function itemKey(item: BoardItem): string {
  return `${item.file}:${item.line}:${item.ruleId}`;
}

/** Board rows use rule identity so two findings on one line remain independent. */
export function buildSlopRows(items: readonly BoardItem[]): SelectItem[] {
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
export function renderSlopText(items: readonly BoardItem[]): string {
  if (items.length === 0) return "slop: no items flagged";
  const lines = items.map(
    (item) => `${item.file}:${item.line}  [${item.confidence} ${item.ruleId}] ${item.ruleName}`,
  );
  return `slop: ${items.length} flagged\n${lines.join("\n")}`;
}

/** Evidence-first readout of one candidate; it does not presume the fix is valid. */
export function renderSlopDetail(item: BoardItem): string[] {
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

/** The board's returned component, plus a live hint readout for a centered frame's legend. */
export type SlopBoard = Component & {
  handleInput(data: string): void;
  /** Current key hint, including the live "N selected" count — for a
   * centered board's frame legend, which can't see the board's
   * internal state on its own. */
  currentHint(): string;
};

/**
 * The board component. Space toggles a row's selection, `a` selects/clears
 * all; Enter dispatches the selection (or drills in with none selected).
 * When `framed`, the frame owns the key legend, so the inline footer is dropped.
 */
export function createSlopBoard(
  items: readonly BoardItem[],
  listTheme: SelectListTheme,
  done: (result: SlopBoardResult) => void,
  framed: boolean = false,
): SlopBoard {
  const selected = new Set<string>();
  let mode: "list" | "detail" = "list";
  let hover = 0;

  const buildList = (): SelectList => {
    const rows = buildSlopRows(items).map((row) => ({
      ...row,
      label: `${selected.has(row.value) ? "[x]" : "[ ]"} ${row.label}`,
    }));
    const built = new SelectList(rows, MAX_VISIBLE, listTheme, LAYOUT);
    built.setSelectedIndex(hover);
    built.onSelectionChange = (item): void => {
      const index = rows.findIndex((row) => row.value === item.value);
      if (index >= 0) hover = index;
    };
    built.onSelect = (): void => {
      if (selected.size > 0) {
        done({ items: items.filter((item) => selected.has(itemKey(item))) });
        return;
      }
      mode = "detail";
      built.invalidate();
    };
    built.onCancel = (): void => {
      done(undefined);
    };
    return built;
  };

  let list = buildList();
  const rebuild = (): void => {
    list = buildList();
    list.invalidate();
  };
  const hint = (): string =>
    selected.size > 0
      ? `${selected.size} selected · ↑↓/wheel · space select · click/enter fix/detail · a all · q/esc`
      : SLOP_BOARD_HINT;

  return {
    get pointerPolicy(): "full" | "click-only" {
      return mode === "list" ? "full" : "click-only";
    },
    render(width: number, context?: RenderContext): string[] {
      const item = items[hover];
      if (mode === "detail" && item !== undefined) {
        const lines = clampLines(renderSlopDetail(item), width);
        context?.publish({
          id: "slop-detail",
          column: 0,
          row: 0,
          width: Math.max(1, width),
          height: Math.max(1, lines.length),
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind !== "activate" && intent.kind !== "dismiss") return;
            mode = "list";
            list.invalidate();
          },
        });
        return lines;
      }
      const listLines = list.render(width, context);
      const lines = framed ? [...listLines] : [...listLines, hint()];
      return clampLines(lines, width);
    },
    currentHint(): string {
      return hint();
    },
    handleInput(data: string): void {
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
    invalidate(): void {
      list.invalidate();
    },
  };
}
