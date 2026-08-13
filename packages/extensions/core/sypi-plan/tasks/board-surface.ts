import type { ThemeColor } from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  getKeybindings,
  type Component,
  type PointerIntent,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputLayer,
  clampLines,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";
import {
  LIST_PANE_WIDTH,
  TASK_BOARD_SPLIT_MIN,
  taskBoardOptions,
  taskBoardViewportRows,
  type BoardAction,
  type LineBuilder,
  type TaskBoardOptionsInput,
  wrapBoardLegend,
} from "./surface-shared.ts";

/** The task board keeps its cursor and its detail pane on one shared surface. */
export function createTaskBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (action: BoardAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  optionsInput: TaskBoardOptionsInput = {},
): Component {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color: ThemeColor, text: string): string => text);
  let selectedIndex = 0;
  let detailFocused = false;
  let closed = false;

  const finish = (action: BoardAction | undefined): void => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const selectedItem = (): SelectItem | undefined => items[selectedIndex];
  const selectIndex = (index: number): void => {
    if (items.length === 0) return;
    const next = Math.max(0, Math.min(index, items.length - 1));
    if (next === selectedIndex) return;
    selectedIndex = next;
    requestRender();
  };
  const moveSelection = (delta: -1 | 1, wrap = true): void => {
    if (items.length === 0) return;
    const next = selectedIndex + delta;
    selectIndex(wrap ? (next < 0 ? items.length - 1 : next >= items.length ? 0 : next) : next);
  };
  const activateSelected = (): void => {
    const item = selectedItem();
    if (item !== undefined) finish({ kind: "show", id: item.value });
  };
  const handlePointer = (index: number, intent: PointerIntent): void => {
    switch (intent.kind) {
      case "hover":
        selectIndex(index);
        return;
      case "activate": {
        const item = items[index];
        if (item !== undefined) {
          selectIndex(index);
          finish({ kind: "show", id: item.value });
        }
        return;
      }
      case "scroll":
        moveSelection(intent.delta, false);
        return;
      case "dismiss":
        finish(undefined);
        return;
      case "drag":
        return;
    }
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };

  function renderTaskList(
    width: number,
    budget: number,
    context: RenderContext | undefined,
  ): string[] {
    if (items.length === 0) {
      const empty = [
        paint("mdHeading", "no tasks yet"),
        paint("muted", "press c to create the first task"),
        paint("dim", "tasks stay in markdown files"),
      ].map((line) => truncateToWidth(line, width, "…"));
      context?.publish({
        id: "tasks-empty",
        column: 0,
        row: 1,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => {
          if (intent.kind === "activate") finish({ kind: "create" });
          else if (intent.kind === "dismiss") finish(undefined);
        },
      });
      return empty.slice(0, Math.max(1, budget));
    }

    const visibleBudget = Math.max(1, budget);
    const needsScroll = items.length > visibleBudget;
    const itemBudget = Math.max(1, needsScroll ? visibleBudget - 1 : visibleBudget);
    const start = Math.max(
      0,
      Math.min(selectedIndex - Math.floor(itemBudget / 2), items.length - itemBudget),
    );
    const lines: string[] = [];
    for (let index = start; index < Math.min(items.length, start + itemBudget); index += 1) {
      const item = items[index];
      if (item === undefined) continue;
      const selected = index === selectedIndex;
      const prefix = selected ? listTheme.selectedPrefix("→ ") : "  ";
      const label = truncateToWidth(item.label, Math.max(1, width - visibleWidth(prefix)), "…");
      const line = `${prefix}${label}`;
      lines.push(selected ? listTheme.selectedText(line) : line);
      const row = lines.length - 1;
      context?.publish({
        id: `task-${item.value}`,
        column: 0,
        row,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => handlePointer(index, intent),
      });
    }
    if (needsScroll) lines.push(listTheme.scrollInfo(`  (${selectedIndex + 1}/${items.length})`));
    return lines;
  }

  function renderDetail(width: number, budget: number): string[] {
    const item = selectedItem();
    if (item === undefined) return [];
    const detail = details?.get(item.value);
    const raw = detail === undefined ? [item.label] : detail(width);
    return clampLines(raw, width).slice(0, Math.max(0, budget));
  }

  function renderBody(width: number, budget: number, context: RenderContext | undefined): string[] {
    if (items.length === 0) return renderTaskList(width, budget, context);
    if (width < TASK_BOARD_SPLIT_MIN) {
      const listBudget = Math.max(1, Math.floor(Math.max(1, budget - 1) / 2));
      const list = renderTaskList(width, listBudget, context);
      const detailBudget = Math.max(0, budget - list.length - 1);
      return [
        ...list,
        paint("dim", "-".repeat(Math.max(1, width))),
        ...renderDetail(width, detailBudget),
      ].slice(0, Math.max(1, budget));
    }

    const leftWidth = detailFocused
      ? Math.max(20, Math.floor(width * 0.28))
      : Math.min(LIST_PANE_WIDTH, Math.max(28, Math.floor(width * 0.35)));
    const gap = 3;
    const rightWidth = Math.max(1, width - leftWidth - gap);
    const left = renderTaskList(leftWidth, budget, context);
    const right = renderDetail(rightWidth, budget);
    const lines: string[] = [];
    for (let row = 0; row < Math.max(left.length, right.length); row += 1) {
      const leftLine = truncateToWidth(left[row] ?? "", leftWidth, "");
      const rightLine = truncateToWidth(right[row] ?? "", rightWidth, "");
      lines.push(
        `${leftLine}${" ".repeat(Math.max(0, leftWidth - visibleWidth(leftLine)))}${paint("dim", " │ ")}${rightLine}`,
      );
    }
    return lines.slice(0, Math.max(1, budget));
  }

  function renderLegend(width: number): string[] {
    if (!fullScreen && options.framed === true) return [];
    const lines = wrapBoardLegend(width);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  }

  function renderSurface(width: number, rows: number, context?: RenderContext): string[] {
    const availableWidth = Math.max(1, Math.floor(width));
    const viewportRows = taskBoardViewportRows(rows);
    const legend = renderLegend(availableWidth);
    if (!fullScreen) {
      const listBudget = Math.max(0, viewportRows - legend.length);
      const body = listBudget === 0 ? [] : renderBody(availableWidth, listBudget, context);
      return clampLines([...body, ...legend], availableWidth).slice(0, viewportRows);
    }

    const item = selectedItem();
    const heading = paint("accent", "tasks");
    const status = paint(
      "dim",
      item === undefined
        ? "empty board"
        : `${items.length} task${items.length === 1 ? "" : "s"} · focus ${item.value}`,
    );
    const header = [truncateToWidth(`${heading}  ${status}`, availableWidth, "…"), ""];
    const bodyBudget = Math.max(0, viewportRows - header.length - legend.length - 1);
    const body =
      bodyBudget === 0
        ? []
        : renderBody(availableWidth, bodyBudget, context?.offset(header.length));
    const separator = body.length === 0 ? [] : [""];
    return clampLines([...header, ...body, ...separator, ...legend], availableWidth).slice(
      0,
      viewportRows,
    );
  }

  function handleInput(data: string): void {
    if (closed) return;
    const kb = getKeybindings();
    if (data === "q") {
      finish(undefined);
      return;
    }
    if (data === "\t" || data === "\x1b[Z") {
      detailFocused = !detailFocused;
      requestRender();
      return;
    }
    if (data === "c") {
      finish({ kind: "create" });
      return;
    }
    if (data === "e" || data === "m" || data === "a") {
      const item = selectedItem();
      if (item !== undefined) {
        const kind = data === "e" ? "edit" : data === "m" ? "move" : "assign";
        finish({ kind, id: item.value });
      }
      return;
    }
    if (kb.matches(data, "tui.select.cancel")) {
      finish(undefined);
      return;
    }
    if (kb.matches(data, "tui.select.up")) {
      moveSelection(-1);
      return;
    }
    if (kb.matches(data, "tui.select.down")) {
      moveSelection(1);
      return;
    }
    if (kb.matches(data, "tui.select.confirm")) activateSelected();
  }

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
