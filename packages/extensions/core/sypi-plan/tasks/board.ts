/**
 * The `/tasks board` themed Kanban: a read-only terminal board computed from
 * the markdown store, one column per status, one compact card per visible
 * task (blocked tasks held out until dependencies clear). `renderKanban` is
 * pure (theme injected), so it tests headless with an identity style.
 */
import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import { clampLines, type Component, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { TaskDoc } from "./frontmatter.ts";
import type { BoardData } from "./store.ts";

const ROW_BUDGET_FLOOR = 3;
const ROW_BUDGET_MAX = 12;
const CENTERED_CHROME_ROWS = 5;

function rowBudget(rows: number | undefined = process.stdout.rows): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return ROW_BUDGET_MAX;
  return Math.min(
    ROW_BUDGET_MAX,
    Math.max(ROW_BUDGET_FLOOR, Math.floor(rows) - CENTERED_CHROME_ROWS),
  );
}

/** The slice of SyPi's `Theme` the board paints with (Theme satisfies it structurally). */
export interface BoardStyle {
  fg(color: ThemeColor, text: string): string;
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
 * One card line: the label painted left and the assignee tucked dim on the
 * right when it fits. The label truncates with an ellipsis so `@name`
 * always survives; a column too narrow for both drops the assignee.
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
  maxCards: number,
): string[] {
  const header = style.bold(
    style.fg("mdHeading", padCell(`${status.toUpperCase()} ${tasks.length}`, width)),
  );
  const rule = style.fg("mdHr", "-".repeat(Math.max(1, width)));
  if (tasks.length === 0) return [header, rule, "", style.fg("dim", padCell("no tasks", width))];
  const shown = tasks.slice(0, maxCards);
  const cards = shown.map((doc) => renderCard(doc, width, style));
  if (tasks.length > maxCards) {
    cards.push(style.fg("dim", padCell(`+${tasks.length - maxCards} more`, width)));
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
  // Read live on every render, not cached at module load — a resized terminal
  // (or a headless caller passing an explicit rows count) must change the cap
  // on the next render, not stay pinned to whatever it was on first import.
  const maxCards = rowBudget();

  // Breakpoint: side-by-side only survives when every status column can hold its
  // MIN_COLUMN floor at once. Below that the columns would overflow `width` and
  // `clampLines` would shear off every column past the first ~1.8 — useless on a
  // phone. So stack the statuses vertically instead: one full-width labeled
  // section per status, its cards listed beneath it.
  const sideBySideFloor = count * MIN_COLUMN + COLUMN_GAP.length * (count - 1);
  if (width < sideBySideFloor) {
    data.statuses.forEach((status, index) => {
      if (index > 0) lines.push("");
      lines.push(...column(status, data.columns.get(status) ?? [], width, style, maxCards));
    });
  } else {
    const columnWidth = Math.max(
      MIN_COLUMN,
      Math.floor((width - COLUMN_GAP.length * (count - 1)) / count),
    );
    const columns = data.statuses.map((status) =>
      column(status, data.columns.get(status) ?? [], columnWidth, style, maxCards),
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
 * The `/tasks board` component: a static Kanban snapshot floated in a
 * centered frame. No row selection — only `q`/esc dismisses it, matching
 * the legend; a stray keystroke must not close the board. The hint is
 * suppressed since the frame draws its own legend.
 */
export function createTaskKanban(data: BoardData, style: BoardStyle, done: () => void): Component {
  return {
    render(width: number): string[] {
      return renderKanban(data, width, style, { hint: false });
    },
    handleInput(key: string): void {
      // `q` dismisses alongside Esc, matching the host's DISMISS_BINDING: a
      // soft keyboard has no Esc. The board is read-only, so every other key
      // is ignored rather than closing it.
      if (key === "q" || key === "\x1b") {
        done();
      }
    },
    invalidate(): void {},
  };
}
