import { basename } from "node:path";
import {
  type Component,
  SelectList,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
} from "@synthryn/sypi-tui";
import {
  isStructuredReportRecord,
  type StructuredReportRecord,
} from "../../../core/report-model.ts";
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
  "enter view · y/c copy all + archive · n new · d delete · a archived · q/esc close";
export const ARCHIVED_REPORTS_HINT = "enter view · d delete · a open · q/esc close";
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

/** Report-list board shared by the open and archived views. */
export function createReportBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  archivedView: boolean,
  done: (result: ReportBoardAction | undefined) => void,
  framed = false,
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
        : [...list.render(width), archivedView ? ARCHIVED_REPORTS_HINT : OPEN_REPORTS_HINT];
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
