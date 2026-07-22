/**
 * jardopi-checkpoint/board — the `/review` branch picker (Convention-A board, L10).
 *
 * A centered, searchable `SelectList` floated over the transcript (T-346) listing
 * the repo's local branches with the current branch first. Typing filters the
 * list by branch-name prefix: the bare `SelectList` exposes `setFilter` but never
 * captures the keystrokes, so this wrapper collects printable input into a query
 * and drives the filter. The centered frame owns the title and key legend
 * ({@link BRANCH_BOARD_HINT}); the board's own top line is the live search
 * feedback — the branch count while idle, the query while filtering — so the
 * user always sees whether a filter is active. Enter reviews the highlighted
 * branch, Esc dismisses. The board only picks a branch name — it runs no git and
 * never edits.
 */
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
  // Wide enough that long branch names read whole in the centered frame.
  maxPrimaryColumnWidth: 72,
};

/** The centered frame's key legend — every key the picker honors. */
export const BRANCH_BOARD_HINT = "type to filter · enter review · esc cancel";

/** The board's idle top line: the branch count, so the surface is never blank. */
export function branchCountLine(count: number): string {
  return count === 1 ? "1 branch" : `${count} branches`;
}

/** The picker's outcome: the chosen branch name, or undefined when dismissed. */
export type BranchBoardResult = string | undefined;

/** Rows: value + label = branch name (the value is what the prefix filter matches). */
export function buildBranchRows(
  branches: readonly string[],
  current: string | undefined,
): SelectItem[] {
  return branches.map((branch) => ({
    value: branch,
    label: branch === current ? `${branch} (current)` : branch,
  }));
}

/** True for a single printable ASCII char — what type-to-filter should consume. */
function isPrintable(data: string): boolean {
  if (data.length !== 1) return false;
  const code = data.charCodeAt(0);
  return code > 0x20 && code <= 0x7e;
}

/**
 * The branch-picker board. Printable keys extend a filter query (prefix match on
 * the branch name), Backspace trims it, and Enter reviews the highlighted branch
 * while Esc dismisses. Arrows/Enter/Esc fall through to the inner `SelectList`.
 */
export function createBranchBoard(
  branches: readonly string[],
  current: string | undefined,
  listTheme: SelectListTheme,
  done: (result: BranchBoardResult) => void,
): Component & { handleInput(data: string): void } {
  const rows = buildBranchRows(branches, current);
  const list = new SelectList(rows, MAX_VISIBLE, listTheme, LAYOUT);
  list.onSelect = (item): void => {
    done(item.value);
  };
  list.onCancel = (): void => {
    done(undefined);
  };

  let query = "";
  const applyFilter = (): void => {
    list.setFilter(query);
    list.invalidate();
  };

  return {
    render(width: number): string[] {
      const header = query === "" ? branchCountLine(branches.length) : `filter: ${query}`;
      return clampLines([header, ...list.render(width)], width);
    },
    handleInput(data: string): void {
      if (data === "\x7f" || data === "\b") {
        if (query !== "") {
          query = query.slice(0, -1);
          applyFilter();
        }
        return;
      }
      if (isPrintable(data)) {
        query += data;
        applyFilter();
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
