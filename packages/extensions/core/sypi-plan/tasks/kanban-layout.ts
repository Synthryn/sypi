import type { RenderContext } from "@synthryn/sypi-tui";
import {
  collapsedColumn,
  interactiveColumn,
  padKanbanLine,
  ticketCount,
} from "./kanban-support.ts";
import type { BoardData } from "./store.ts";
import {
  KANBAN_CARD_ROWS,
  KANBAN_COLUMN_GAP,
  KANBAN_HEADER_ROWS,
  KANBAN_MIN_COLUMN,
  truncateTaskText,
  type Fg,
} from "./surface-shared.ts";

interface KanbanColumnLayoutOptions {
  readonly width: number;
  readonly budget: number;
  readonly context: RenderContext | undefined;
  readonly view: BoardData;
  readonly allData: BoardData;
  readonly selectedColumn: number;
  readonly selectedRow: number;
  readonly paint: Fg;
  readonly select: (column: number, row: number) => void;
  readonly open: (id: string) => void;
  readonly create: () => void;
  readonly dismiss: () => void;
}

/** Render status columns, collapsing them around focus when they no longer fit side by side. */
export function renderKanbanColumns(options: KanbanColumnLayoutOptions): string[] {
  const {
    width,
    budget,
    context,
    view,
    allData,
    selectedColumn,
    selectedRow,
    paint,
    select,
    open,
  } = options;
  const statuses = view.statuses;
  if (statuses.length === 0 || ticketCount(view) === 0) {
    const hasTasks = ticketCount(allData) > 0;
    const emptyTitle = hasTasks ? "no tickets match this view" : "no tickets yet";
    const emptyHint = hasTasks
      ? "press r to reset filters · / to search"
      : "press c to create the first ticket";
    const empty = [
      paint("mdHeading", emptyTitle),
      paint("muted", emptyHint),
      paint("dim", "tickets stay in markdown files"),
    ].map((line) => truncateTaskText(line, width, "…"));
    context?.publish({
      id: "tasks-empty",
      column: 0,
      row: 1,
      width: Math.max(1, width),
      height: 1,
      clickOnly: true,
      handlePointer: (intent): void => {
        if (intent.kind === "activate") options.create();
        else if (intent.kind === "dismiss") options.dismiss();
      },
    });
    return empty.slice(0, Math.max(1, budget));
  }

  const sideBySideFloor =
    statuses.length * KANBAN_MIN_COLUMN + KANBAN_COLUMN_GAP * Math.max(0, statuses.length - 1);
  const narrow = width < sideBySideFloor;
  const footerRows =
    (view.blocked.length > 0 ? (narrow ? 1 : 2) : 0) + (view.skipped.length > 0 ? 1 : 0);
  const lines: string[] = [];
  if (narrow) {
    const selectedStatus = statuses[selectedColumn];
    const selectedTasks =
      selectedStatus === undefined ? [] : (view.columns.get(selectedStatus) ?? []);
    const activeMinimumRows =
      selectedTasks.length === 0 ? KANBAN_HEADER_ROWS + 1 : KANBAN_HEADER_ROWS + 3;
    const collapsedCapacity = Math.max(0, budget - footerRows - activeMinimumRows);
    const windowSize = Math.min(statuses.length, collapsedCapacity + 1);
    const windowStart = Math.max(
      0,
      Math.min(selectedColumn - Math.floor((windowSize - 1) / 2), statuses.length - windowSize),
    );
    const windowEnd = windowStart + windowSize;
    const collapsedRows = Math.max(0, windowSize - 1);
    const activeBudget = Math.max(1, budget - footerRows - collapsedRows);
    const maxCards = Math.max(
      1,
      Math.floor(Math.max(1, activeBudget - KANBAN_HEADER_ROWS + 1) / KANBAN_CARD_ROWS),
    );
    statuses.slice(windowStart, windowEnd).forEach((status, windowIndex) => {
      const index = windowStart + windowIndex;
      const tasks = view.columns.get(status) ?? [];
      if (index !== selectedColumn) {
        lines.push(
          collapsedColumn(status, tasks, width, index, lines.length, context, paint, select),
        );
        return;
      }
      const active = interactiveColumn(
        status,
        tasks,
        width,
        index,
        selectedColumn,
        selectedRow,
        maxCards,
        lines.length,
        0,
        context,
        paint,
        select,
        open,
        false,
        statuses.length > 1 ? `${index + 1}/${statuses.length}` : undefined,
      );
      if (active.at(-1) === "") active.pop();
      lines.push(...active);
    });
  } else {
    const maxCards = Math.max(
      1,
      Math.floor(Math.max(1, budget - footerRows - KANBAN_HEADER_ROWS) / KANBAN_CARD_ROWS),
    );
    const columnWidth = Math.max(
      KANBAN_MIN_COLUMN,
      Math.floor((width - KANBAN_COLUMN_GAP * (statuses.length - 1)) / statuses.length),
    );
    const columns = statuses.map((status, index) =>
      interactiveColumn(
        status,
        view.columns.get(status) ?? [],
        columnWidth,
        index,
        selectedColumn,
        selectedRow,
        maxCards,
        0,
        index * (columnWidth + KANBAN_COLUMN_GAP),
        context,
        paint,
        select,
        open,
      ),
    );
    const height = Math.max(...columns.map((column) => column.length));
    for (let row = 0; row < height; row += 1) {
      lines.push(
        columns
          .map((column) => padKanbanLine(column[row] ?? "", columnWidth))
          .join(" ".repeat(KANBAN_COLUMN_GAP))
          .trimEnd(),
      );
    }
  }
  if (view.blocked.length > 0) {
    if (!narrow) lines.push("");
    lines.push(
      paint(
        "dim",
        truncateTaskText(
          `blocked ${view.blocked.length} (deps pending): ${view.blocked.map((doc) => doc.meta.id).join(", ")}`,
          width,
          "…",
        ),
      ),
    );
  }
  if (view.skipped.length > 0) {
    lines.push(
      paint(
        "dim",
        truncateTaskText(
          `skipped ${view.skipped.length} unreadable: ${view.skipped.map((entry) => entry.file).join(", ")}`,
          width,
          "…",
        ),
      ),
    );
  }
  return lines.slice(0, Math.max(1, budget));
}
