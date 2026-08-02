/**
 * sypi-report/board — the `/report` board.
 *
 * Mirrors the `sypi-memory` board split: a pure row-builder plus a thin
 * `SelectList` wrapper that intercepts the action keys and delegates
 * everything else to the list. Two views share the component: the open view
 * (Enter view · y/c copy all + archive · n new · d delete · a archived) and
 * the archived view (Enter view · d delete · a back to open).
 */
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { basename } from "node:path";
import { isStructuredReportRecord } from "@synthryn/sypi-coding-agent/extension-api";
import { clampLines } from "../../core/width.ts";
import type { StoredReportRecord } from "./store.ts";

/** One board action the board resolves to (`undefined` = esc/cancel). */
export type ReportBoardAction =
  | { kind: "view"; id: string }
  | { kind: "delete"; id: string }
  | { kind: "copy" }
  | { kind: "new" }
  | { kind: "toggle" };

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
};
export const OPEN_HINT =
  "enter view · y/c copy all + archive · n new · d delete · a archived · q/esc close";
export const ARCHIVED_HINT = "enter view · d delete · a open · q/esc close";
const MAX_LABEL = 60;

/** Flatten whitespace and cap length so a row's label stays one readable line. */
function collapse(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}

/** Compact relative age: now · 5m · 3h · 2d. */
export function age(now: number, then: number): string {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function whereOf(record: StoredReportRecord): string {
  if (isStructuredReportRecord(record)) return "structured draft";
  if (record.repo === undefined) return basename(record.cwd);
  return record.branch === undefined ? record.repo : `${record.repo}@${record.branch}`;
}

export function buildReportBoardRows(
  records: readonly StoredReportRecord[],
  now: number,
): SelectItem[] {
  return records.map((record) => ({
    value: record.id,
    label: collapse(isStructuredReportRecord(record) ? record.title : record.text),
    description: `${age(now, record.createdAt)} · ${whereOf(record)}${
      isStructuredReportRecord(record) ? ` · ${record.kind}` : ""
    }`,
  }));
}

/**
 * The board component: a `SelectList` wrapped so single-letter action keys
 * (`y`/`c` copy-all, `n` new, `d` delete, `a` archive toggle) resolve
 * directly; `framed` boards draw the key legend themselves, so pass `false` to keep the inline hint.
 */
export function createReportBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  archivedView: boolean,
  done: (result: ReportBoardAction | undefined) => void,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "view", id: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      const lines = framed
        ? [...list.render(width)]
        : [...list.render(width), archivedView ? ARCHIVED_HINT : OPEN_HINT];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (!archivedView && (data === "y" || data === "c")) {
        done({ kind: "copy" });
        return;
      }
      if (!archivedView && data === "n") {
        done({ kind: "new" });
        return;
      }
      if (data === "d") {
        const item = list.getSelectedItem();
        if (item !== null) done({ kind: "delete", id: item.value });
        return;
      }
      if (data === "a") {
        done({ kind: "toggle" });
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
