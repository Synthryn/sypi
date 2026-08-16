import {
  ActionBar,
  boardShell,
  composeComponent,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  getKeybindings,
  type Component,
  type RenderContext,
  type TuiInputLayer,
} from "@synthryn/sypi-tui";
import type { TaskDoc } from "./frontmatter.ts";
import { renderFilterButton, renderFilterMenu, renderSearchBar } from "./kanban-controls.ts";
import { renderKanbanColumns } from "./kanban-layout.ts";
import {
  filteredBoard,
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
  KANBAN_LEGEND_SEGMENTS,
  TASK_DOWN_KEYS,
  TASK_FILTER_MENU_MAX_ROWS,
  TASK_LEFT_KEYS,
  TASK_RIGHT_KEYS,
  TASK_UP_KEYS,
  taskBoardOptions,
  taskBoardViewportRows,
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
  let latestData = sourceData();
  let renderSnapshot: BoardData | undefined;
  const boardData = (): BoardData => renderSnapshot ?? latestData;
  let filter: TaskFilter = { kind: "all" };
  let searchQuery = "";
  let searchMode = false;
  let filterMenuOpen = false;
  let focus: "board" | "sidebar" = "board";
  let selectedColumn = latestData.statuses.findIndex(
    (status) => (latestData.columns.get(status)?.length ?? 0) > 0,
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

  let viewCache:
    | {
        readonly data: BoardData;
        readonly filter: string;
        readonly query: string;
        readonly view: BoardData;
      }
    | undefined;
  const currentBoard = (): BoardData => {
    const currentData = boardData();
    const currentFilter = taskFilterKey(filter);
    if (
      viewCache?.data === currentData &&
      viewCache.filter === currentFilter &&
      viewCache.query === searchQuery
    ) {
      return viewCache.view;
    }
    const view = filteredBoard(currentData, filter, searchQuery);
    viewCache = { data: currentData, filter: currentFilter, query: searchQuery, view };
    return view;
  };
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
    const view = currentBoard();
    const status = view.statuses[column];
    if (status === undefined) return;
    const tasks = view.columns.get(status) ?? [];
    const nextRow = tasks.length === 0 ? 0 : Math.max(0, Math.min(row, tasks.length - 1));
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
    const statuses = currentBoard().statuses;
    if (statuses.length === 0) return;
    const next = (selectedColumn + delta + statuses.length) % statuses.length;
    select(next, selectedRow);
  };
  const open = (id: string, mode: "view" | "edit" = "view"): void => {
    if (options.openTicket !== undefined) options.openTicket(id, mode);
    else finish({ kind: "show", id });
  };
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

  type KanbanAction = "create" | "filters" | "reset" | "edit" | "move" | "assign";
  const actionKeys = new Set(["c", "f", "r", "e", "m", "a"]);
  const actionBar = new ActionBar<KanbanAction, TaskDoc | undefined>({
    actions: [
      { id: "create", value: "create", keys: ["c"], label: "create" },
      { id: "filters", value: "filters", keys: ["f"], label: "filters" },
      { id: "reset", value: "reset", keys: ["r"], label: "reset" },
      {
        id: "edit",
        value: "edit",
        keys: ["e"],
        label: "edit",
        enabled: (task) => task !== undefined,
      },
      {
        id: "move",
        value: "move",
        keys: ["m"],
        label: "move",
        enabled: (task) => task !== undefined,
      },
      {
        id: "assign",
        value: "assign",
        keys: ["a"],
        label: "assign",
        enabled: (task) => task !== undefined,
      },
    ],
    getState: current,
    onAction: ({ value }) => {
      if (value === "create") {
        finish({ kind: "create" });
        return;
      }
      if (value === "filters") {
        openFilterMenu();
        return;
      }
      if (value === "reset") {
        resetFilters();
        return;
      }
      const task = current();
      if (task === undefined) return;
      if (value === "edit" && options.openTicket !== undefined) {
        open(task.meta.id, "edit");
        return;
      }
      finish({ kind: value, id: task.meta.id });
    },
    onCancel: () => undefined,
    regionIdPrefix: "task-action",
    legend: false,
  });

  const renderLegend = (width: number): string[] => {
    if (!fullScreen && options.framed === true) return [];
    const segments =
      width < 60
        ? ["↑↓/wheel", "←→/hover", "enter/click", "/ search", "f filters", "q close"]
        : KANBAN_LEGEND_SEGMENTS;
    const lines = wrapBoardLegend(width, segments);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  };

  const renderBoardBody = (
    width: number,
    budget: number,
    context: RenderContext | undefined,
    view: BoardData,
    allData: BoardData,
  ): string[] => {
    const menuRows = filterMenuOpen
      ? Math.min(
          TASK_FILTER_MENU_MAX_ROWS,
          Math.max(1, Math.floor(Math.max(1, budget) * 0.3)),
          Math.max(0, budget - 2),
        )
      : 0;
    const boardBudget = Math.max(1, budget - menuRows - 1);
    selectedColumn =
      view.statuses.length === 0
        ? 0
        : Math.max(0, Math.min(selectedColumn, view.statuses.length - 1));
    const columns = renderKanbanColumns({
      width,
      budget: boardBudget,
      context,
      view,
      allData,
      selectedColumn,
      selectedRow,
      paint,
      select,
      open,
      create: () => finish({ kind: "create" }),
      dismiss: () => finish(undefined),
    });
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
            allData,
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
          allData,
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

  const renderHeader = (width: number, context?: RenderContext): string[] => {
    const view = currentBoard();
    return renderSearchBar({
      width,
      shown: ticketCount(view),
      total: ticketCount(latestData),
      context,
      searchMode,
      searchQuery,
      paint,
      activate: () => {
        filterMenuOpen = false;
        searchMode = !searchMode;
        focus = "board";
        requestRender();
      },
    });
  };

  const renderActionFooter = (width: number, context?: RenderContext): string[] => {
    if (searchMode || filterMenuOpen || (!fullScreen && options.framed === true)) return [];
    return actionBar.render(width, context);
  };

  const renderBody = (
    width: number,
    budget: number,
    context: RenderContext | undefined,
  ): string[] => renderBoardBody(width, budget, context, currentBoard(), latestData);

  const withSnapshot = <Value>(render: () => Value): Value => {
    latestData = sourceData();
    renderSnapshot = latestData;
    viewCache = undefined;
    try {
      return render();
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
    if (
      actionKeys.has(dataKey) &&
      (focus !== "sidebar" || dataKey === "c" || dataKey === "f" || dataKey === "r")
    ) {
      const action = actionBar.handleInput(dataKey);
      if (action !== "ignored") return;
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

  const boardBody: Component = {
    inputLayer,
    cancelClaim,
    render: (width, context) => renderBody(width, taskBoardViewportRows(), context),
    renderViewport: (width, rows, context) =>
      renderBody(width, taskBoardViewportRows(rows), context),
    handleInput,
    invalidate(): void {
      viewCache = undefined;
      requestRender();
    },
    dispose(): void {
      actionBar.dispose();
    },
  };
  const shell = boardShell({
    header: renderHeader,
    body: boardBody,
    footer: renderActionFooter,
    legend: renderLegend,
    placement: fullScreen ? "full" : "anchored",
    minimumBodyRows: 4,
  });
  return composeComponent(shell, {
    childOwnership: "owned",
    render: (child, width, context) =>
      withSnapshot(() => {
        const lines = child.render(width, context);
        return fullScreen ? lines.map((line) => padKanbanLine(line, width)) : lines;
      }),
    renderViewport: (child, width, rows, context) =>
      withSnapshot(() => {
        const lines = child.renderViewport(width, rows, context);
        return fullScreen ? lines.map((line) => padKanbanLine(line, width)) : lines;
      }),
  });
}
