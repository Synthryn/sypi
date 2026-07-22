/**
 * jardopi-tasks/board — the `/tasks board` themed Kanban.
 *
 * A read-only terminal Kanban computed from the markdown store: one column per
 * configured status, one compact card per visible task (blocked tasks are held
 * out until their dependencies clear). Rendered in the jardopi theme — every
 * colour is a theme token via the injected `fg` (never hardcoded), and every
 * line funnels through `clampLines` so an over-wide terminal degrades instead
 * of crashing the session (core/width).
 *
 * `renderKanban` is pure (theme injected), so the whole board tests headless
 * with an identity style; `createTaskKanban` wraps it as a Convention-A
 * component that any key dismisses.
 */
import type { Component } from "@earendil-works/pi-tui";
import {
  clampLines,
  type MdColor,
  rowBudget,
  rule as ruleLine,
  truncateToWidth,
  visibleWidth,
} from "../../core/index.ts";
import type { TaskDoc } from "./frontmatter.ts";
import type { BoardData } from "./store.ts";

/** The slice of Pi's `Theme` the board paints with (Theme satisfies it structurally). */
export interface BoardStyle {
  fg(color: MdColor, text: string): string;
  bold(text: string): string;
}

/** Identity style for the non-TUI dump and headless tests. */
export const PLAIN_STYLE: BoardStyle = { fg: (_color, text) => text, bold: (text) => text };

/** One-line key hint shown under the board. */
export const KANBAN_HINT = "q/esc close";

/** A floored column width, wide enough for a real card once the frame gives us room. */
const MIN_COLUMN = 18;
/** Three spaces between columns — a touch of air now the board floats centered. */
const COLUMN_GAP = "   ";
/**
 * Cap cards per column so a repo with hundreds of tasks stays one screen. Sized
 * from the terminal height via core's `rowBudget()` — 12 on a desktop/unknown
 * terminal (byte-identical to the old fixed cap's effect), fewer on a short
 * phone viewport so the board never overruns the few rows there are (T-360).
 */
const MAX_CARDS = rowBudget();

/** `!!` high · `!` medium · nothing otherwise — a compact priority marker. */
function priorityMark(priority: string | null): string {
  if (priority === "high") return "!!";
  if (priority === "medium") return "!";
  return "";
}

/** One card's plain (uncoloured) label: `T-001 !! Title`. */
export function cardLabel(doc: TaskDoc): string {
  return [doc.meta.id, priorityMark(doc.meta.priority), doc.meta.title]
    .filter((part) => part !== "")
    .join(" ");
}

/** Truncate to `width` visible columns (ANSI/wide-char aware) and right-pad with spaces. */
function padCell(text: string, width: number): string {
  const clipped = truncateToWidth(text, width, "…");
  const gap = width - visibleWidth(clipped);
  return gap > 0 ? clipped + " ".repeat(gap) : clipped;
}

/**
 * One card line: the label painted left and — now the columns are wide — the
 * assignee tucked dim on the right when it fits. The label yields first,
 * truncating with an ellipsis so the `@name` always survives; a column too
 * narrow for both drops the assignee and pads the label alone.
 */
function renderCard(doc: TaskDoc, width: number, style: BoardStyle): string {
  const label = cardLabel(doc);
  const who = doc.meta.assignee !== null ? `@${doc.meta.assignee}` : "";
  const whoWidth = visibleWidth(who);
  if (who === "" || whoWidth + 2 >= width) return style.fg("text", padCell(label, width));
  const left = truncateToWidth(label, width - whoWidth - 1, "…");
  const gap = Math.max(1, width - visibleWidth(left) - whoWidth);
  return style.fg("text", left) + " ".repeat(gap) + style.fg("dim", who);
}

/** Build one column's coloured lines: header, rule, a spacer, then cards. */
function column(
  status: string,
  tasks: readonly TaskDoc[],
  width: number,
  style: BoardStyle,
): string[] {
  const header = style.bold(
    style.fg("mdHeading", padCell(`${status.toUpperCase()} ${tasks.length}`, width)),
  );
  const rule = style.fg("mdHr", ruleLine()(width)[0] ?? "");
  if (tasks.length === 0) return [header, rule, "", style.fg("dim", padCell("no tasks", width))];
  const shown = tasks.slice(0, MAX_CARDS);
  const cards = shown.map((doc) => renderCard(doc, width, style));
  if (tasks.length > MAX_CARDS) {
    cards.push(style.fg("dim", padCell(`+${tasks.length - MAX_CARDS} more`, width)));
  }
  return [header, rule, "", ...cards];
}

/** Extra render controls for the Kanban (the framed board draws its own hint). */
export interface KanbanOptions {
  /** Append the `q/esc close` hint row (default true — the framed board sets false). */
  readonly hint?: boolean;
}

/** Render the whole Kanban to terminal lines, clamped to `width`. */
export function renderKanban(
  data: BoardData,
  width: number,
  style: BoardStyle,
  options: KanbanOptions = {},
): string[] {
  const count = Math.max(1, data.statuses.length);
  const lines: string[] = [];

  // Breakpoint: side-by-side only survives when every status column can hold its
  // MIN_COLUMN floor at once. Below that the columns would overflow `width` and
  // `clampLines` would shear off every column past the first ~1.8 — useless on a
  // phone. So stack the statuses vertically instead: one full-width labeled
  // section per status, its cards listed beneath it (T-360). At/above the
  // breakpoint the historical side-by-side layout renders byte-for-byte unchanged.
  const sideBySideFloor = count * MIN_COLUMN + COLUMN_GAP.length * (count - 1);
  if (width < sideBySideFloor) {
    data.statuses.forEach((status, index) => {
      if (index > 0) lines.push("");
      lines.push(...column(status, data.columns.get(status) ?? [], width, style));
    });
  } else {
    const columnWidth = Math.max(
      MIN_COLUMN,
      Math.floor((width - COLUMN_GAP.length * (count - 1)) / count),
    );
    const columns = data.statuses.map((status) =>
      column(status, data.columns.get(status) ?? [], columnWidth, style),
    );
    const rows = columns.length === 0 ? 0 : Math.max(...columns.map((lines_) => lines_.length));
    const blank = " ".repeat(columnWidth);
    for (let row = 0; row < rows; row += 1) {
      lines.push(columns.map((lines_) => lines_[row] ?? blank).join(COLUMN_GAP));
    }
  }

  if (data.blocked.length > 0) {
    const ids = data.blocked.map((doc) => doc.meta.id).join(", ");
    lines.push("");
    lines.push(style.fg("dim", `⋯ ${data.blocked.length} blocked (deps pending): ${ids}`));
  }
  if (data.skipped.length > 0) {
    const files = data.skipped.map((entry) => entry.file).join(", ");
    lines.push(style.fg("dim", `skipped ${data.skipped.length} unreadable: ${files}`));
  }
  if (options.hint ?? true) lines.push(style.fg("muted", KANBAN_HINT));
  return clampLines(lines, width);
}

/**
 * The `/tasks board` component: a static Kanban snapshot floated in a centered
 * frame. It has no row selection — any key (Esc, Enter, …) dismisses it —
 * so it stays a fast read-only glance. The hint is suppressed here because the
 * centered frame draws the `q/esc close` legend on its own bottom rule.
 */
export function createTaskKanban(data: BoardData, style: BoardStyle, done: () => void): Component {
  return {
    render(width: number): string[] {
      return renderKanban(data, width, style, { hint: false });
    },
    handleInput(_data: string): void {
      done();
    },
    invalidate(): void {},
  };
}
