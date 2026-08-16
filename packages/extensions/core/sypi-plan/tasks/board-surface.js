import {
  ActionBar,
  BoardShell,
  composeComponent,
  fitLine,
  ListDetail,
} from "@synthryn/sypi-coding-agent/extension-api";
import { getKeybindings } from "@synthryn/sypi-tui";
import {
  LIST_PANE_WIDTH,
  TASK_BOARD_SPLIT_MIN,
  taskBoardOptions,
  taskBoardViewportRows,
  wrapBoardLegend,
} from "./surface-shared.js";
const ACTION_KEYS = new Set(["c", "e", "m", "a"]);
const ACTIONS = [
  { id: "create", value: "create", keys: ["c"], label: "create" },
  {
    id: "edit",
    value: "edit",
    keys: ["e"],
    label: "edit",
    enabled: (selectedId) => selectedId !== undefined,
  },
  {
    id: "move",
    value: "move",
    keys: ["m"],
    label: "move",
    enabled: (selectedId) => selectedId !== undefined,
  },
  {
    id: "assign",
    value: "assign",
    keys: ["a"],
    label: "assign",
    enabled: (selectedId) => selectedId !== undefined,
  },
];
const ACTION_LEGEND_SEGMENTS = ["q/esc close", "↑↓/wheel focus", "enter/click show", "tab detail"];
function taskRegionContext(context, items) {
  return {
    publish: (region) => {
      const match = /^task-(\d+)$/u.exec(region.id);
      const index = match === null ? undefined : Number.parseInt(match[1] ?? "", 10);
      const item = index === undefined ? undefined : items[index];
      context.publish(item === undefined ? region : { ...region, id: `task-${item.value}` });
    },
    offset: (rows, columns = 0) => taskRegionContext(context.offset(rows, columns), items),
    setBounds: (bounds, anchor) => context.setBounds?.(bounds, anchor),
  };
}
function compactActionLabel(text) {
  return text.replace(/^(?:> | {2})\[([^\]]+)\]\s+/u, "$1 ");
}
/** The task board keeps its cursor and its detail pane on one shared surface. */
export function createTaskBoard(items, listTheme, done, details, optionsInput = {}) {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color, text) => text);
  let selectedId = items[0]?.value;
  let closed = false;
  const finish = (action) => {
    if (closed) return;
    if (action === undefined) closed = true;
    done(action);
  };
  const finishTaskAction = (kind) => {
    if (selectedId !== undefined) finish({ kind, id: selectedId });
  };
  const listDetail = new ListDetail({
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
    renderDetail: (selection, context) => {
      const detail = details?.get(selection.value);
      return detail === undefined ? [selection.item.label] : detail(context.columns);
    },
    onSelectionChange: (selection) => {
      selectedId = selection.value;
      requestRender();
    },
    onActivePaneChange: () => requestRender(),
    onSelect: (selection) => finish({ kind: "show", id: selection.value }),
    onCancel: () => finish(undefined),
  });
  const body = composeComponent(listDetail, {
    childOwnership: "borrowed",
    render: (child, width, context) =>
      child.render(width, context === undefined ? undefined : taskRegionContext(context, items)),
    renderViewport: (child, width, rows, context) =>
      child.renderViewport(
        width,
        rows,
        context === undefined ? undefined : taskRegionContext(context, items),
      ),
  });
  const actionBar = new ActionBar({
    actions: ACTIONS,
    getState: () => selectedId,
    onAction: ({ value }) => {
      if (value === "create") finish({ kind: "create" });
      else finishTaskAction(value);
    },
    onCancel: () => finish(undefined),
    onFocusChange: () => requestRender(),
    regionIdPrefix: "task-action",
    legend: (_state, width) => wrapBoardLegend(width, ACTION_LEGEND_SEGMENTS),
    theme: {
      action: (text) => paint("muted", compactActionLabel(text)),
      focused: (text) => paint("accent", text),
      disabled: (text) => paint("dim", text),
      legend: (text) => paint("muted", text),
    },
  });
  const shell = new BoardShell({
    placement: fullScreen ? "full" : "anchored",
    childOwnership: "borrowed",
    state: items.length === 0 ? { kind: "empty" } : { kind: "ready" },
    body,
    empty: (width, context) => {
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
        handlePointer: (intent) => {
          if (intent.kind === "activate") finish({ kind: "create" });
          else if (intent.kind === "dismiss") finish(undefined);
        },
      });
      return lines;
    },
    header: (width) => {
      if (!fullScreen) return [];
      const status =
        selectedId === undefined
          ? "empty board"
          : `${items.length} task${items.length === 1 ? "" : "s"} · focus ${selectedId}`;
      return [fitLine(`${paint("accent", "tasks")}  ${paint("dim", status)}`, width), ""];
    },
    footer: (width, context) => {
      if (!fullScreen && options.framed === true) return [];
      const lines = actionBar.render(width, context);
      return fullScreen ? ["", ...lines] : lines;
    },
  });
  const handleInput = (data) => {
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
  const inputLayer = {
    pointerPolicy: "full",
    directPointer: true,
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
      else shell.inputLayer?.handleInput(event);
    },
  };
  const cancelClaim = {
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
    invalidate() {
      shell.invalidate();
      actionBar.invalidate();
      requestRender();
    },
    dispose() {
      shell.dispose();
      listDetail.dispose();
      actionBar.dispose();
    },
  };
}
