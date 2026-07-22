/**
 * jardopi-report/board — the `/report` board (L10 boardOnEnterStandard).
 *
 * Mirrors the `jardopi-memory` board split: a pure row-builder plus a thin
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
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { basename } from "node:path";
import { clampLines } from "../../core/index.ts";
import type { ReportRecord } from "./store.ts";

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
/** Key hints, one per view. */
export const OPEN_HINT =
  "enter view · y/c copy all + archive · n new · d delete · a archived · esc close";
export const ARCHIVED_HINT = "enter view · d delete · a open · esc close";
/** Longest label shown per row before truncation. */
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

function whereOf(record: ReportRecord): string {
  if (record.repo === undefined) return basename(record.cwd);
  return record.branch === undefined ? record.repo : `${record.repo}@${record.branch}`;
}

/** Board rows: label = the complaint, description = age + where it was filed. */
export function buildReportBoardRows(records: readonly ReportRecord[], now: number): SelectItem[] {
  return records.map((record) => ({
    value: record.id,
    label: collapse(record.text),
    description: `${age(now, record.createdAt)} · ${whereOf(record)}`,
  }));
}

/**
 * The board component: a `SelectList` (Enter → `view`, Esc → cancel) wrapped
 * so the single-letter action keys resolve directly — `y`/`c` copy-all (open
 * view only), `n` new (open view only), `d` delete the hovered row, `a`
 * toggles open/archived. Every other key delegates to the list.
 *
 * `framed` (T-346, centered-overlay boards): the frame draws the key legend
 * on its own bottom rule, so the inner board must not repeat it. Anchored
 * mounts leave it `false` and keep the inline hint.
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
