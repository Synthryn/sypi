import { basename } from "node:path";
import {
  type CancelClaim,
  type Component,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import {
  isStructuredReportRecord,
  type StructuredReportRecord,
} from "../../../core/report-model.ts";
import { Picker } from "../../../core/tui/picker.ts";
import { clampLines } from "../../../core/tui/width.ts";

export interface LegacyReportBoardRecord {
  readonly id: string;
  readonly createdAt: number;
  readonly text: string;
  readonly cwd: string;
  readonly repo?: string;
  readonly branch?: string;
}

export type ReportBoardRecord = LegacyReportBoardRecord | StructuredReportRecord;

export type ReportBoardAction =
  | { readonly kind: "view"; readonly id: string }
  | { readonly kind: "delete"; readonly id: string }
  | { readonly kind: "copy" }
  | { readonly kind: "new" }
  | { readonly kind: "toggle" };

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 20,
  maxPrimaryColumnWidth: 48,
};
export const OPEN_REPORTS_HINT =
  "↑↓/wheel move · enter/click view · y/c copy all + archive · n new · d delete · a archived · q/esc/click outside close";
export const ARCHIVED_REPORTS_HINT =
  "↑↓/wheel move · enter/click view · d delete · a open · q/esc/click outside close";
/** Legend while a delete is armed: only `y` destroys, so every other key is safe. */
export const DELETE_REPORT_HINT = "y delete for good · n/esc/click outside keep";
const DELETE_CONFIRM_ACTION = "[ delete ]";
const DELETE_KEEP_ACTION = "[ keep ]";
const DELETE_ACTIONS = `${DELETE_CONFIRM_ACTION}  ${DELETE_KEEP_ACTION}`;
const MAX_LABEL = 60;

function collapse(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > MAX_LABEL ? `${flat.slice(0, MAX_LABEL - 1)}…` : flat;
}

/** Compact relative age for a report row. */
export function reportAge(now: number, then: number): string {
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

function reportLocation(record: ReportBoardRecord): string {
  if (isStructuredReportRecord(record)) return "structured draft";
  if (record.repo === undefined) return basename(record.cwd);
  return record.branch === undefined ? record.repo : `${record.repo}@${record.branch}`;
}

function displayWidth(value: number): number {
  return Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 1;
}

export function buildReportBoardRows(
  records: readonly ReportBoardRecord[],
  now: number,
): SelectItem[] {
  return records.map((record) => ({
    value: record.id,
    label: collapse(isStructuredReportRecord(record) ? record.title : record.text),
    description: `${reportAge(now, record.createdAt)} · ${reportLocation(record)}${
      isStructuredReportRecord(record) ? ` · ${record.kind}` : ""
    }`,
  }));
}

export interface ReportBoard extends Component {
  /** Legend for the step the board is on; a framed host draws it as the footer. */
  legend(): string;
  /** Close the board, or back out of its armed delete step, from pointer dismissal. */
  readonly cancelClaim: CancelClaim;
}

/** Report-list board shared by the open and archived views. */
export function createReportBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  archivedView: boolean,
  done: (result: ReportBoardAction | undefined) => void,
  framed = false,
): ReportBoard {
  const list = new Picker<string>({
    items,
    selectedIndex: 0,
    theme: listTheme,
    layout: { ...BOARD_LAYOUT, regionIdPrefix: "select-item" },
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    emptyState: archivedView ? "no archived reports" : "no open reports",
    onSelect: ({ value }): void => done({ kind: "view", id: value }),
    onCancel: (): void => done(undefined),
  });
  // A report has no undo and no backup, so `d` only arms the delete; nothing
  // leaves the store until `y` is pressed against this row.
  let armed: SelectItem | undefined;
  const legend = (): string => {
    if (armed !== undefined) return DELETE_REPORT_HINT;
    return archivedView ? ARCHIVED_REPORTS_HINT : OPEN_REPORTS_HINT;
  };
  const confirmDelete = (): void => {
    const target = armed;
    armed = undefined;
    if (target !== undefined) done({ kind: "delete", id: target.value });
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => true,
    settle: () => {
      if (armed !== undefined) {
        armed = undefined;
        return;
      }
      done(undefined);
    },
  };
  return {
    legend,
    cancelClaim,
    get pointerPolicy(): "full" | "click-only" {
      return armed === undefined ? "full" : "click-only";
    },
    render(width: number, context?: RenderContext): string[] {
      const listLines = list.render(width, armed === undefined ? context : undefined);
      const columns = displayWidth(width);
      const inlineActions = columns >= DELETE_ACTIONS.length;
      const prompt =
        armed === undefined
          ? []
          : [
              `delete "${armed.label}"?`,
              ...(inlineActions ? [DELETE_ACTIONS] : [DELETE_CONFIRM_ACTION, DELETE_KEEP_ACTION]),
            ];
      if (armed !== undefined) {
        const row = listLines.length + 1;
        context?.publish({
          id: "report-delete-confirm",
          column: 0,
          row,
          width: Math.min(columns, DELETE_CONFIRM_ACTION.length),
          height: 1,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate") confirmDelete();
            else if (intent.kind === "dismiss") armed = undefined;
          },
        });
        context?.publish({
          id: "report-delete-keep",
          column: inlineActions ? DELETE_CONFIRM_ACTION.length + 2 : 0,
          row: inlineActions ? row : row + 1,
          width: Math.min(columns, DELETE_KEEP_ACTION.length),
          height: 1,
          clickOnly: true,
          handlePointer: (intent) => {
            if (intent.kind === "activate" || intent.kind === "dismiss") armed = undefined;
          },
        });
      }
      const lines = framed ? [...listLines, ...prompt] : [...listLines, ...prompt, legend()];
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (armed !== undefined) {
        if (data === "y") {
          confirmDelete();
          return;
        }
        if (data === "n" || data === "q" || data === "\u001b") armed = undefined;
        return;
      }
      if (!archivedView && (data === "y" || data === "c")) {
        done({ kind: "copy" });
        return;
      }
      if (!archivedView && data === "n") {
        done({ kind: "new" });
        return;
      }
      if (data === "d") {
        armed = list.getSelection()?.item;
        return;
      }
      if (data === "a") {
        done({ kind: "toggle" });
        return;
      }
      if (data === "q") {
        done(undefined);
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}
