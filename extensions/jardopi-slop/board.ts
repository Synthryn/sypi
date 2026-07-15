/**
 * jardopi-slop/board — the `/slop` Convention-A board (L10 clause 6).
 *
 * An anchored `SelectList` mounted in place of the editor (`overlay:false`,
 * like native `/model`), listing the flagged items: row = `file:line`, subtitle
 * = rule name + the first line of its fix. The board is read/navigate only —
 * Enter and Esc both dismiss it. Fixing stays with the agent/owner via normal
 * edit tools (no write op).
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
}

/** One-line key hint shown under the list. */
export const SLOP_BOARD_HINT = "enter/esc close · fixes are the agent's job";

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

/**
 * The board component: a `SelectList` whose select/cancel both close it (a
 * read-only board). A key-hint footer trails the rows.
 */
export function createSlopBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: undefined) => void,
): Component {
  const list = new SelectList(items, MAX_VISIBLE, listTheme, LAYOUT);
  list.onSelect = (): void => {
    done(undefined);
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      return clampLines([...list.render(width), SLOP_BOARD_HINT], width);
    },
    handleInput(data: string): void {
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
