/**
 * sypi-checkpoint/board — the `/review` branch picker.
 * `SelectList` exposes `setFilter` but never captures keystrokes, so this wrapper
 * collects printable input into a query and drives the filter itself.
 */
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { truncateToWidth } from "@synthryn/sypi-tui";

const MAX_VISIBLE = 14;
const LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 16,
  // Wide enough that long branch names read whole in the centered frame.
  maxPrimaryColumnWidth: 72,
};

export const BRANCH_BOARD_HINT = "type to filter · enter review · q/esc cancel";

/** The board's idle top line: the branch count, so the surface is never blank. */
export function branchCountLine(count: number): string {
  return count === 1 ? "1 branch" : `${count} branches`;
}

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

function isPrintable(data: string): boolean {
  if (data.length !== 1) return false;
  const code = data.charCodeAt(0);
  return code > 0x20 && code <= 0x7e;
}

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
      return [header, ...list.render(width)].map((line) =>
        truncateToWidth(line, Math.max(1, width), "…"),
      );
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
