import {
  ActionBar,
  BoardShell,
  composeComponent,
  fitLine,
  ListDetail,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type CancelClaim,
  type Component,
  getKeybindings,
  type RenderContext,
  type SelectItem,
  type SelectListTheme,
  type TuiInputLayer,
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

type TaskActionKind = "create" | "edit" | "move" | "assign";

const ACTION_KEYS = new Set(["c", "e", "m", "a"]);
const ACTIONS = [
  { id: "create", value: "create", keys: ["c"], label: "create" },
  {
    id: "edit",
    value: "edit",
    keys: ["e"],
    label: "edit",
    enabled: (selectedId: string | undefined): boolean => selectedId !== undefined,
  },
  {
    id: "move",
    value: "move",
    keys: ["m"],
    label: "move",
    enabled: (selectedId: string | undefined): boolean => selectedId !== undefined,
  },
  {
    id: "assign",
    value: "assign",
    keys: ["a"],
    label: "assign",
    enabled: (selectedId: string | undefined): boolean => selectedId !== undefined,
  },
] as const;

const ACTION_LEGEND_SEGMENTS = [
  "q/esc close",
  "↑↓/wheel focus",
  "enter/click show",
  "tab detail",
] as const;

function taskRegionContext(context: RenderContext, items: readonly SelectItem[]): RenderContext {
  return {
    publish: (region): void => {
      const match = /^task-(\d+)$/u.exec(region.id);
      const index = match === null ? undefined : Number.parseInt(match[1] ?? "", 10);
      const item = index === undefined ? undefined : items[index];
      context.publish(item === undefined ? region : { ...region, id: `task-${item.value}` });
    },
    offset: (rows, columns = 0): RenderContext =>
      taskRegionContext(context.offset(rows, columns), items),
    setBounds: (bounds, anchor): void => context.setBounds?.(bounds, anchor),
  };
}

function compactActionLabel(text: string): string {
  return text.replace(/^(?:> | {2})\[([^\]]+)\]\s+/u, "$1 ");
}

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
  let selectedId = items[0]?.value;
  let closed = false;

  const finish = (action: BoardAction | undefined): void => {
    if (closed) return;
    if (action === undefined) closed = true;
    done(action);
  };
  const finishTaskAction = (kind: Exclude<TaskActionKind, "create">): void => {
    if (selectedId !== undefined) finish({ kind, id: selectedId });
  };

  const listDetail = new ListDetail<string>({
    items,
    listTheme,
    listLegend: false,
    listEmptyState: "no tasks yet",
    listLayout: { regionIdPrefix: "task" },
    maxVisibleRows: taskBoardViewportRows(),
    breakpoint: TASK_BOARD_SPLIT_MIN,
    gap: 3,
    narrowMode: "stack",
    listSize: { kind: "fixed", columns: LIST_PANE_WIDTH },
    detailEmptyState: "no details available",
    detailScrollbar: "auto",
    renderDetail: (selection, context): readonly string[] => {
      const detail = details?.get(selection.value);
      return detail === undefined ? [selection.item.label] : detail(context.columns);
    },
    onSelectionChange: (selection): void => {
      selectedId = selection.value;
      requestRender();
    },
    onActivePaneChange: (): void => requestRender(),
    onSelect: (selection): void => finish({ kind: "show", id: selection.value }),
    onCancel: (): void => finish(undefined),
  });
  const body = composeComponent(listDetail, {
    childOwnership: "borrowed",
    render: (child, width, context): string[] =>
      child.render(width, context === undefined ? undefined : taskRegionContext(context, items)),
    renderViewport: (child, width, rows, context): string[] =>
      child.renderViewport(
        width,
        rows,
        context === undefined ? undefined : taskRegionContext(context, items),
      ),
  });

  const actionBar = new ActionBar<TaskActionKind, string | undefined>({
    actions: ACTIONS,
    getState: () => selectedId,
    onAction: ({ value }): void => {
      if (value === "create") finish({ kind: "create" });
      else finishTaskAction(value);
    },
    onCancel: (): void => finish(undefined),
    onFocusChange: (): void => requestRender(),
    regionIdPrefix: "task-action",
    legend: (_state, width) => wrapBoardLegend(width, ACTION_LEGEND_SEGMENTS),
    theme: {
      action: (text): string => paint("muted", compactActionLabel(text)),
      focused: (text): string => paint("accent", text),
      disabled: (text): string => paint("dim", text),
      legend: (text): string => paint("muted", text),
    },
  });

  const shell = new BoardShell({
    placement: fullScreen ? "full" : "anchored",
    childOwnership: "borrowed",
    state: items.length === 0 ? { kind: "empty" } : { kind: "ready" },
    body,
    empty: (width, context): string[] => {
      const lines = [
        paint("mdHeading", "no tasks yet"),
        paint("muted", "press c to create the first task"),
        paint("dim", "tasks stay in markdown files"),
      ].map((line) => fitLine(line, width));
      context?.publish({
        id: "tasks-empty",
        column: 0,
        row: Math.min(1, Math.max(0, lines.length - 1)),
        width: Math.max(1, width),
        height: 1,
        clickOnly: true,
        handlePointer: (intent): void => {
          if (intent.kind === "activate") finish({ kind: "create" });
          else if (intent.kind === "dismiss") finish(undefined);
        },
      });
      return lines;
    },
    header: (width): string[] => {
      if (!fullScreen) return [];
      const status =
        selectedId === undefined
          ? "empty board"
          : `${items.length} task${items.length === 1 ? "" : "s"} · focus ${selectedId}`;
      return [fitLine(`${paint("accent", "tasks")}  ${paint("dim", status)}`, width), ""];
    },
    footer: (width, context): string[] => {
      if (!fullScreen && options.framed === true) return [];
      const lines = actionBar.render(width, context);
      return fullScreen ? ["", ...lines] : lines;
    },
  });

  const handleInput = (data: string): void => {
    if (closed) return;
    if (ACTION_KEYS.has(data)) {
      actionBar.handleInput(data);
      return;
    }
    if (data === "q" || getKeybindings().matches(data, "tui.select.cancel")) {
      finish(undefined);
      return;
    }
    shell.handleInput(data);
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    directPointer: true,
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };

  return {
    inputLayer,
    cancelClaim,
    pointerPolicy: "full",
    render: (width, context) => shell.renderViewport(width, taskBoardViewportRows(), context),
    renderViewport: (width, rows, context) => shell.renderViewport(width, rows, context),
    handleInput,
    invalidate(): void {
      shell.invalidate();
      actionBar.invalidate();
      requestRender();
    },
    dispose(): void {
      shell.dispose();
      listDetail.dispose();
      actionBar.dispose();
    },
  };
}
