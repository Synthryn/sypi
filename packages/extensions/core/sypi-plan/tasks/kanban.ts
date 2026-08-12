import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  getKeybindings,
  type Component,
  type RenderContext,
  type TuiInputLayer,
  clampLines,
} from "@synthryn/sypi-tui";
import type { TaskDoc } from "./frontmatter.ts";
import { renderFilterButton, renderFilterMenu, renderSearchBar } from "./kanban-controls.ts";
import {
  filteredBoard,
  interactiveColumn,
  padKanbanLine,
  taskFilterItems,
  taskFilterKey,
  taskFilterLabel,
  ticketCount,
  type TaskFilter,
  type TaskFilterItem,
} from "./kanban-support.ts";
import type { BoardData } from "./store.ts";
import {
  KANBAN_CARD_ROWS,
  KANBAN_COLUMN_GAP,
  KANBAN_HEADER_ROWS,
  KANBAN_LEGEND_SEGMENTS,
  KANBAN_MIN_COLUMN,
  TASK_DOWN_KEYS,
  TASK_FILTER_MENU_MAX_ROWS,
  TASK_LEFT_KEYS,
  TASK_RIGHT_KEYS,
  TASK_UP_KEYS,
  taskBoardOptions,
  taskBoardViewportRows,
  truncateTaskText,
  type BoardAction,
  type TaskBoardOptionsInput,
  wrapBoardLegend,
} from "./surface-shared.ts";

/** Interactive multi-column board used by the bare `/tasks` command. */
export function createTaskKanbanBoard(
  data: BoardData,
  done: (action: BoardAction | undefined) => void,
  optionsInput: TaskBoardOptionsInput = {},
): Component {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color: ThemeColor, text: string): string => text);
  const sourceData = (): BoardData => options.readData?.() ?? data;
  let renderSnapshot: BoardData | undefined;
  const boardData = (): BoardData => renderSnapshot ?? sourceData();
  let filter: TaskFilter = { kind: "all" };
  let searchQuery = "";
  let searchMode = false;
  let filterMenuOpen = false;
  let focus: "board" | "sidebar" = "board";
  const initialData = sourceData();
  let selectedColumn = initialData.statuses.findIndex(
    (status) => (initialData.columns.get(status)?.length ?? 0) > 0,
  );
  if (selectedColumn < 0) selectedColumn = 0;
  let selectedRow = 0;
  let sidebarIndex = 0;
  let closed = false;

  const finish = (action: BoardAction | undefined): void => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };

  const currentBoard = (): BoardData => filteredBoard(boardData(), filter, searchQuery);
  const sidebarItems = (): TaskFilterItem[] => taskFilterItems(boardData(), searchQuery);
  const clampSidebarIndex = (items: readonly TaskFilterItem[]): void => {
    sidebarIndex = Math.max(0, Math.min(sidebarIndex, Math.max(0, items.length - 1)));
  };
  const filterKey = (): string => taskFilterKey(filter);
  const alignSidebar = (): TaskFilterItem[] => {
    const items = sidebarItems();
    const active = items.findIndex((item) => item.key === filterKey());
    if (active >= 0) sidebarIndex = active;
    clampSidebarIndex(items);
    return items;
  };
  const resetSelection = (): void => {
    const view = currentBoard();
    const first = view.statuses.findIndex((status) => (view.columns.get(status)?.length ?? 0) > 0);
    selectedColumn = first < 0 ? 0 : first;
    selectedRow = 0;
  };
  const tasksFor = (column: number): readonly TaskDoc[] => {
    const view = currentBoard();
    const status = view.statuses[column];
    return status === undefined ? [] : (view.columns.get(status) ?? []);
  };
  const select = (column: number, row: number): void => {
    const tasks = tasksFor(column);
    if (tasks.length === 0) return;
    const nextRow = Math.max(0, Math.min(row, tasks.length - 1));
    if (column === selectedColumn && nextRow === selectedRow) return;
    selectedColumn = column;
    selectedRow = nextRow;
    requestRender();
  };
  const current = (): TaskDoc | undefined => tasksFor(selectedColumn)[selectedRow];
  const moveVertical = (delta: -1 | 1): void => {
    const tasks = tasksFor(selectedColumn);
    if (tasks.length === 0) return;
    const next = selectedRow + delta;
    select(selectedColumn, next < 0 ? tasks.length - 1 : next >= tasks.length ? 0 : next);
  };
  const moveHorizontal = (delta: -1 | 1): void => {
    const statuses = sourceData().statuses;
    if (statuses.length === 0) return;
    for (let step = 1; step <= statuses.length; step += 1) {
      const next = (selectedColumn + delta * step + statuses.length) % statuses.length;
      const tasks = tasksFor(next);
      if (tasks.length > 0) {
        select(next, Math.min(selectedRow, tasks.length - 1));
        return;
      }
    }
  };
  const open = (id: string, mode: "view" | "edit" = "view"): void => {
    if (options.openTicket !== undefined) options.openTicket(id, mode);
    else finish({ kind: "show", id });
  };
  const selectPointer = (column: number, row: number): void => select(column, row);
  const setFilter = (next: TaskFilter): void => {
    filter = next;
    resetSelection();
    alignSidebar();
    requestRender();
  };
  const openFilterMenu = (): void => {
    filterMenuOpen = true;
    focus = "sidebar";
    alignSidebar();
    requestRender();
  };
  const moveFilterMenu = (delta: -1 | 1): void => {
    const items = sidebarItems();
    if (items.length === 0) return;
    clampSidebarIndex(items);
    sidebarIndex = (sidebarIndex + delta + items.length) % items.length;
    requestRender();
  };
  const activateFilterMenu = (): void => {
    const items = sidebarItems();
    clampSidebarIndex(items);
    const item = items[sidebarIndex];
    if (item === undefined) return;
    setFilter(item.filter);
    filterMenuOpen = false;
    focus = "board";
  };
  const updateSearch = (next: string): void => {
    searchQuery = next;
    resetSelection();
    alignSidebar();
    requestRender();
  };
  const resetFilters = (): void => {
    filter = { kind: "all" };
    updateSearch("");
  };

  const renderLegend = (width: number): string[] => {
    if (!fullScreen && options.framed === true) return [];
    const segments =
      width < 60
        ? ["↑↓", "←→", "enter", "/ search", "f filters", "q close"]
        : KANBAN_LEGEND_SEGMENTS;
    const lines = wrapBoardLegend(width, segments);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  };

  const renderColumns = (
    width: number,
    budget: number,
    context: RenderContext | undefined,
    view: BoardData,
    minimumColumn: number,
  ): string[] => {
    const statuses = view.statuses;
    if (statuses.length === 0 || ticketCount(view) === 0) {
      const hasTasks = ticketCount(boardData()) > 0;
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
        handlePointer: (intent): void => {
          if (intent.kind === "activate") finish({ kind: "create" });
          else if (intent.kind === "dismiss") finish(undefined);
        },
      });
      return empty.slice(0, Math.max(1, budget));
    }

    const footerRows = (view.blocked.length > 0 ? 2 : 0) + (view.skipped.length > 0 ? 1 : 0);
    const maxCards = Math.max(
      1,
      Math.floor(Math.max(1, budget - footerRows - KANBAN_HEADER_ROWS) / KANBAN_CARD_ROWS),
    );
    const sideBySideFloor =
      statuses.length * minimumColumn + KANBAN_COLUMN_GAP * Math.max(0, statuses.length - 1);
    const lines: string[] = [];
    if (width < sideBySideFloor) {
      statuses.forEach((status, index) => {
        if (index > 0) lines.push("");
        const column = interactiveColumn(
          status,
          view.columns.get(status) ?? [],
          width,
          index,
          selectedColumn,
          selectedRow,
          maxCards,
          lines.length,
          0,
          context,
          paint,
          selectPointer,
          open,
        );
        lines.push(...column);
      });
    } else {
      const columnWidth = Math.max(
        minimumColumn,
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
          selectPointer,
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
      lines.push("");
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
  };

  const renderBoardBody = (
    width: number,
    budget: number,
    context: RenderContext | undefined,
  ): string[] => {
    const view = currentBoard();
    const menuRows = filterMenuOpen
      ? Math.min(
          TASK_FILTER_MENU_MAX_ROWS,
          Math.max(1, Math.floor(Math.max(1, budget) * 0.3)),
          Math.max(0, budget - 2),
        )
      : 0;
    const boardBudget = Math.max(1, budget - menuRows - 1);
    const columns = renderColumns(width, boardBudget, context, view, KANBAN_MIN_COLUMN);
    const board = [...columns];
    while (board.length < boardBudget) board.push("");
    const controls = filterMenuOpen
      ? [
          ...renderFilterMenu({
            width,
            budget: menuRows,
            context: context?.offset(boardBudget),
            paint,
            items: sidebarItems(),
            sidebarIndex,
            activeKey: filterKey(),
            setSidebarIndex: (index) => {
              sidebarIndex = index;
            },
            activate: activateFilterMenu,
            move: moveFilterMenu,
            requestRender,
          }),
          ...renderFilterButton({
            width,
            context: context?.offset(boardBudget + menuRows),
            view,
            allData: boardData(),
            filterLabel: taskFilterLabel(filter),
            paint,
            sidebarFocused: focus === "sidebar",
            focusSidebar: () => {
              focus = "sidebar";
            },
            open: openFilterMenu,
            move: moveFilterMenu,
            requestRender,
          }),
        ]
      : renderFilterButton({
          width,
          context: context?.offset(boardBudget),
          view,
          allData: boardData(),
          filterLabel: taskFilterLabel(filter),
          paint,
          sidebarFocused: focus === "sidebar",
          focusSidebar: () => {
            focus = "sidebar";
          },
          open: openFilterMenu,
          move: moveFilterMenu,
          requestRender,
        });
    return [...board.slice(0, boardBudget), ...controls].slice(0, Math.max(1, budget));
  };

  const renderSurface = (width: number, rows: number, context?: RenderContext): string[] => {
    renderSnapshot = sourceData();
    try {
      const availableWidth = Math.max(1, Math.floor(width));
      const viewportRows = taskBoardViewportRows(rows);
      const view = currentBoard();
      const total = ticketCount(boardData());
      const shown = ticketCount(view);
      const searchBar = renderSearchBar({
        width: availableWidth,
        shown,
        total,
        context,
        searchMode,
        searchQuery,
        paint,
        activate: () => {
          filterMenuOpen = false;
          searchMode = true;
          focus = "board";
          requestRender();
        },
      });
      const legend = renderLegend(availableWidth);
      const bodyBudget = Math.max(0, viewportRows - legend.length - searchBar.length);
      const body =
        bodyBudget === 0
          ? []
          : renderBoardBody(availableWidth, bodyBudget, context?.offset(searchBar.length));
      if (!fullScreen) {
        return clampLines([...searchBar, ...body, ...legend], availableWidth).slice(
          0,
          viewportRows,
        );
      }
      const lines = clampLines([...searchBar, ...body, ...legend], availableWidth).slice(
        0,
        viewportRows,
      );
      while (lines.length < viewportRows) lines.push("");
      return lines.map((line) => padKanbanLine(line, availableWidth));
    } finally {
      renderSnapshot = undefined;
    }
  };

  const handleInput = (dataKey: string): void => {
    if (closed) return;
    const kb = getKeybindings();
    if (searchMode) {
      if (kb.matches(dataKey, "tui.input.submit") || dataKey === "\n" || dataKey === "\r") {
        searchMode = false;
        focus = "board";
        requestRender();
        return;
      }
      if (dataKey === "\x1b" || kb.matches(dataKey, "tui.select.cancel")) {
        searchMode = false;
        focus = "board";
        requestRender();
        return;
      }
      if (kb.matches(dataKey, "tui.editor.deleteCharBackward") || dataKey === "\x7f") {
        updateSearch(Array.from(searchQuery).slice(0, -1).join(""));
        return;
      }
      if (
        !Array.from(dataKey).some((char) => {
          const code = char.charCodeAt(0);
          return code < 32 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
        })
      ) {
        updateSearch(searchQuery + dataKey);
      }
      return;
    }
    const isConfirm =
      dataKey === "\r" ||
      dataKey === "\n" ||
      dataKey === "\x1bOM" ||
      kb.matches(dataKey, "tui.select.confirm");
    const isCancel =
      dataKey === "q" || dataKey === "\x1b" || kb.matches(dataKey, "tui.select.cancel");
    const isUp =
      dataKey === "j" || TASK_DOWN_KEYS.has(dataKey) || kb.matches(dataKey, "tui.select.down");
    const isDown =
      dataKey === "k" || TASK_UP_KEYS.has(dataKey) || kb.matches(dataKey, "tui.select.up");
    if (filterMenuOpen) {
      if (isCancel) {
        filterMenuOpen = false;
        focus = "board";
        requestRender();
        return;
      }
      if (isUp) {
        moveFilterMenu(1);
        return;
      }
      if (isDown) {
        moveFilterMenu(-1);
        return;
      }
      if (isConfirm) {
        activateFilterMenu();
        return;
      }
      return;
    }
    if (dataKey === "q") {
      finish(undefined);
      return;
    }
    if (dataKey === "c") {
      finish({ kind: "create" });
      return;
    }
    if (dataKey === "f") {
      openFilterMenu();
      return;
    }
    if (dataKey === "\t" || dataKey === "\x1b[Z") {
      focus = focus === "board" ? "sidebar" : "board";
      filterMenuOpen = false;
      alignSidebar();
      requestRender();
      return;
    }
    if (dataKey === "/") {
      searchMode = true;
      filterMenuOpen = false;
      focus = "board";
      requestRender();
      return;
    }
    if (dataKey === "r") {
      resetFilters();
      return;
    }
    if (focus === "sidebar") {
      if (isUp) {
        openFilterMenu();
        moveFilterMenu(1);
        return;
      }
      if (isDown) {
        openFilterMenu();
        moveFilterMenu(-1);
        return;
      }
      if (isConfirm) {
        openFilterMenu();
        return;
      }
      return;
    }
    if (dataKey === "e" || dataKey === "m" || dataKey === "a") {
      const task = current();
      if (task !== undefined) {
        if (dataKey === "e" && options.openTicket !== undefined) {
          open(task.meta.id, "edit");
          return;
        }
        finish({
          kind: dataKey === "e" ? "edit" : dataKey === "m" ? "move" : "assign",
          id: task.meta.id,
        });
      }
      return;
    }
    if (dataKey === "h" || TASK_LEFT_KEYS.has(dataKey)) {
      moveHorizontal(-1);
      return;
    }
    if (dataKey === "l" || TASK_RIGHT_KEYS.has(dataKey)) {
      moveHorizontal(1);
      return;
    }
    if (isUp) {
      moveVertical(1);
      return;
    }
    if (isDown) {
      moveVertical(-1);
      return;
    }
    if (kb.matches(dataKey, "tui.select.cancel")) {
      finish(undefined);
      return;
    }
    if (isConfirm) {
      const task = current();
      if (task !== undefined) open(task.meta.id);
    }
  };

  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => {
      if (filterMenuOpen || searchMode) {
        filterMenuOpen = false;
        searchMode = false;
        focus = "board";
        requestRender();
        return;
      }
      finish(undefined);
    },
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  return {
    inputLayer,
    cancelClaim,
    render: (width, context) => renderSurface(width, taskBoardViewportRows(), context),
    renderViewport: (width, rows, context) => renderSurface(width, rows, context),
    handleInput,
    invalidate(): void {
      requestRender();
    },
  };
}
