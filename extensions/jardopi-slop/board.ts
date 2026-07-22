/**
 * jardopi-slop/board — the `/slop` Convention-A board (L10 clause 6).
 *
 * A `SelectList` mounted as a centered floating card (`mountBoard`,
 * `height: "centered"`), listing the flagged items: row = `file:line`, subtitle
 * = rule name + the first line of its fix. Space toggles a row's `[x]`
 * selection, `a` selects/clears all; Enter with a selection dispatches those
 * items for fixing (the caller wires the ask-each-time flow), while Enter on an
 * unselected list drills into a diff-like detail view of the flagged snippet.
 * Esc dismisses. The board never edits — fixing is dispatched to the agent.
 */
import { basename } from "node:path";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { clampLines } from "../../core/index.ts";

const MAX_VISIBLE = 14;
const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  maxPrimaryColumnWidth: 32,
};

/** One flagged item as the board renders it. */
export interface BoardItem {
  file: string;
  line: number;
  ruleName: string;
  fix: string;
  /** The flagged text (the scan's captured match) — shown in the drill-in. */
  snippet: string;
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
export const SLOP_BOARD_HINT = "space select · a all · enter fix/detail · esc close";

/** Back-out hint shown under the drill-in detail view. */
export const SLOP_DETAIL_HINT = "enter/esc back";

/** Board rows: value = `file:line`, label = `basename:line`, subtitle = rule + fix. */
export function buildSlopRows(items: readonly BoardItem[]): SelectItem[] {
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
export function renderSlopText(items: readonly BoardItem[]): string {
  if (items.length === 0) return "slop: no items flagged";
  const lines = items.map((item) => `${item.file}:${item.line}  ${item.ruleName}`);
  return `slop: ${items.length} flagged\n${lines.join("\n")}`;
}

/** Diff-like readout of one flagged item — its snippet marked for removal. */
export function renderSlopDetail(item: BoardItem): string[] {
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

/** The board's returned component, plus a live hint readout for a centered frame's legend. */
export type SlopBoard = Component & {
  handleInput(data: string): void;
  /** Current key hint, including the live "N selected" count — for a
   * centered board's frame legend (T-346), which can't see the board's
   * internal state on its own. */
  currentHint(): string;
};

/**
 * The board component. Space toggles the hovered row's selection, `a`
 * selects/clears all; Enter dispatches the selected items (or, with none
 * selected, drills into the hovered item's detail). Esc dismisses. Selection
 * markers live in the row labels, so a toggle rebuilds the `SelectList` while
 * preserving the hovered index.
 *
 * `framed` (T-346, centered-overlay boards): the frame draws the key legend
 * on its own bottom rule (reading `currentHint()`), so the inner board must
 * not repeat it inline. Anchored mounts leave it `false` and keep the list's
 * own inline footer.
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
        done({ items: items.filter((item) => selected.has(`${item.file}:${item.line}`)) });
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
    selected.size > 0 ? `${SLOP_BOARD_HINT} · ${selected.size} selected` : SLOP_BOARD_HINT;

  return {
    render(width: number): string[] {
      const item = items[hover];
      if (mode === "detail" && item !== undefined) {
        return clampLines(renderSlopDetail(item), width);
      }
      const lines = framed ? [...list.render(width)] : [...list.render(width), hint()];
      return clampLines(lines, width);
    },
    currentHint(): string {
      return hint();
    },
    handleInput(data: string): void {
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
    invalidate(): void {
      list.invalidate();
    },
  };
}
