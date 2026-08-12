import { getKeybindings, clampLines, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import { PLAIN_STYLE, renderKanban } from "./board.js";
import { parseTaskArgs, taskCommandParams, taskParameters, TASKS_USAGE } from "./command.js";
import { runTaskOperation, taskLine } from "./task-operations.js";
import { runBoard } from "./interactive.js";
import { buildBoard, openStore } from "./store.js";
/** Complete key legend for the task board; narrow boards wrap it by segment. */
const BOARD_LEGEND_SEGMENTS = [
  "↑↓/wheel focus",
  "enter/click show",
  "c create",
  "e edit",
  "m move",
  "a assign",
  "tab detail",
  "q/esc close",
];
export const BOARD_HINT = BOARD_LEGEND_SEGMENTS.join(" · ");
const KANBAN_LEGEND_SEGMENTS = [
  "↑↓ move",
  "←→ cols",
  "enter open",
  "/ search",
  "f filters",
  "r reset",
  "q/esc close",
];
export const TASK_KANBAN_HINT = KANBAN_LEGEND_SEGMENTS.join(" · ");
const LIST_PANE_WIDTH = 34;
const DETAIL_BODY_LINES = 8;
const TASK_BOARD_SPLIT_MIN = 72;
const TASK_BOARD_DEFAULT_ROWS = 40;
const KANBAN_MIN_COLUMN = 16;
const KANBAN_COLUMN_GAP = 3;
const KANBAN_CARD_ROWS = 4;
const KANBAN_HEADER_ROWS = 2;
const TASK_FILTER_ITEM_LIMIT = 8;
const TASK_FILTER_MENU_MAX_ROWS = 5;
const MODAL_VIEWPORT_FRACTION = 0.9;
const TASK_UP_KEYS = new Set(["up", "\x1b[A", "\x1bOA"]);
const TASK_DOWN_KEYS = new Set(["down", "\x1b[B", "\x1bOB"]);
const TASK_LEFT_KEYS = new Set(["left", "\x1b[D", "\x1bOD"]);
const TASK_RIGHT_KEYS = new Set(["right", "\x1b[C", "\x1bOC"]);
export function taskBoardViewportRows(rows = process.stdout.rows) {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) {
    return TASK_BOARD_DEFAULT_ROWS;
  }
  return Math.max(1, Math.floor(rows));
}
function wrapBoardLegend(width, segments = BOARD_LEGEND_SEGMENTS) {
  const limit = Math.max(1, Math.floor(width));
  const lines = [];
  let current = "";
  for (const segment of segments) {
    const next = current === "" ? segment : `${current} · ${segment}`;
    if (current !== "" && visibleWidth(next) > limit) {
      lines.push(current);
      current = segment;
    } else {
      current = next;
    }
  }
  if (current !== "") lines.push(current);
  return lines.map((line) => truncateToWidth(line, limit, "…"));
}
function taskBoardOptions(input) {
  return typeof input === "boolean" ? { framed: input } : input;
}
export function buildTaskRows(docs) {
  return docs.map((doc) => ({ value: doc.meta.id, label: taskLine(doc) }));
}
/** Human priority label for the detail pane (`—` when unset). */
function priorityLabel(priority) {
  if (priority === "high") return "!! high";
  if (priority === "medium") return "! medium";
  if (priority === "low") return "low";
  return "—";
}
/**
 * The selected task's detail pane (the right half of the two-pane board): its
 * title as a heading, the editable metadata as an aligned label/value block,
 * and a short preview of the body. A width-aware `LineBuilder` so long values wrap.
 */
export function taskDetail(doc, blocking, fg) {
  const meta = doc.meta;
  const rows = [
    ["status", meta.status],
    ["priority", priorityLabel(meta.priority)],
    ["assignee", meta.assignee !== null ? `@${meta.assignee}` : "—"],
    ["tags", meta.tags.length > 0 ? meta.tags.join(", ") : "—"],
    ["depends", meta.depends_on.length > 0 ? meta.depends_on.join(", ") : "—"],
    ["updated", meta.updated_at],
  ];
  if (blocking.length > 0) {
    rows.push(["blocked by", blocking.join(", ")]);
  }
  return (width) => {
    const inner = Math.max(1, width);
    const out = [fg("dim", meta.id), fg("mdHeading", truncateToWidth(meta.title, inner, "…"))];
    out.push("");
    const labelWidth = Math.min(12, Math.max(...rows.map(([label]) => label.length)));
    for (const [label, value] of rows) {
      const line = `${fg("muted", label.padEnd(labelWidth))}  ${fg(value === "—" ? "dim" : "text", value)}`;
      out.push(truncateToWidth(line, inner, "…"));
    }
    const body = doc.body.trim();
    if (body !== "") {
      out.push("");
      out.push(fg("dim", "-".repeat(inner)));
      for (const raw of body.split("\n").slice(0, DETAIL_BODY_LINES)) {
        if (raw.trim() === "") out.push("");
        else out.push(fg("text", truncateToWidth(raw, inner, "…")));
      }
    }
    return out;
  };
}
/**
 * The task board owns the shared surface's cursor and row map. The selected
 * row expands into the detail pane; rendered regions keep hover, wheel, and
 * click on the same cursor path as arrow keys and Enter.
 */
export function createTaskBoard(items, listTheme, done, details, optionsInput = {}) {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color, text) => text);
  let selectedIndex = 0;
  let detailFocused = false;
  let closed = false;
  const finish = (action) => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const selectedItem = () => items[selectedIndex];
  const selectIndex = (index) => {
    if (items.length === 0) return;
    const next = Math.max(0, Math.min(index, items.length - 1));
    if (next === selectedIndex) return;
    selectedIndex = next;
    requestRender();
  };
  const moveSelection = (delta) => {
    if (items.length === 0) return;
    const next = selectedIndex + delta;
    selectIndex(next < 0 ? items.length - 1 : next >= items.length ? 0 : next);
  };
  const activateSelected = () => {
    const item = selectedItem();
    if (item !== undefined) finish({ kind: "show", id: item.value });
  };
  const handlePointer = (index, intent) => {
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
        moveSelection(intent.delta);
        return;
      case "dismiss":
        finish(undefined);
        return;
      case "drag":
        return;
    }
  };
  const cancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  function renderTaskList(width, budget, context) {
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
    const lines = [];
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
  function renderDetail(width, budget) {
    const item = selectedItem();
    if (item === undefined) return [];
    const detail = details?.get(item.value);
    const raw = detail === undefined ? [item.label] : detail(width);
    return clampLines(raw, width).slice(0, Math.max(0, budget));
  }
  function renderBody(width, budget, context) {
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
    const lines = [];
    for (let row = 0; row < Math.max(left.length, right.length); row += 1) {
      const leftLine = truncateToWidth(left[row] ?? "", leftWidth, "");
      const rightLine = truncateToWidth(right[row] ?? "", rightWidth, "");
      lines.push(
        `${leftLine}${" ".repeat(Math.max(0, leftWidth - visibleWidth(leftLine)))}${paint("dim", " │ ")}${rightLine}`,
      );
    }
    return lines.slice(0, Math.max(1, budget));
  }
  function renderLegend(width) {
    if (!fullScreen && options.framed === true) return [];
    const lines = wrapBoardLegend(width);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  }
  function renderSurface(width, rows, context) {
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
  function handleInput(data) {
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
    invalidate() {
      requestRender();
    },
  };
}
function taskPriorityMark(priority) {
  if (priority === "high") return "!!";
  if (priority === "medium") return "!";
  return "";
}
function taskProgress(body) {
  let total = 0;
  let complete = 0;
  for (const match of body.matchAll(/^- \[([ xX])\]/gm)) {
    total += 1;
    if (match[1]?.toLowerCase() === "x") complete += 1;
  }
  return total === 0 ? undefined : `${complete}/${total}`;
}
function truncateTaskText(text, width, ellipsis = "…") {
  const clipped = truncateToWidth(text, width, ellipsis);
  return text.includes("\x1b") ? clipped : clipped.replaceAll("\x1b[0m", "");
}
function taskCardMeta(doc) {
  const parts = [];
  if (doc.meta.assignee !== null) parts.push(`@${doc.meta.assignee}`);
  for (const tag of doc.meta.tags.slice(0, 3)) parts.push(`#${tag}`);
  const progress = taskProgress(doc.body);
  if (progress !== undefined) parts.push(progress);
  if (doc.meta.depends_on.length > 0) {
    parts.push(`${doc.meta.depends_on.length} dep${doc.meta.depends_on.length === 1 ? "" : "s"}`);
  }
  return parts.length === 0 ? "" : parts.join(" · ");
}
function padKanbanLine(line, width) {
  const shown = truncateTaskText(line, Math.max(1, width), "…");
  return `${shown}${" ".repeat(Math.max(0, width - visibleWidth(shown)))}`;
}
function renderTaskTicket(doc, width, selected, paint) {
  const priority = taskPriorityMark(doc.meta.priority);
  const heading = `${selected ? ">" : " "} ${doc.meta.id}${priority === "" ? "" : ` ${priority}`}`;
  const title = `  ${doc.meta.title}`;
  const metadata = `  ${taskCardMeta(doc)}`;
  return [
    paint(selected ? "accent" : "muted", truncateTaskText(heading, width, "…")),
    paint("text", truncateTaskText(title, width, "…")),
    paint("dim", truncateTaskText(metadata, width, "…")),
    "",
  ];
}
function boardRecords(data) {
  const records = [];
  for (const status of data.statuses) {
    for (const doc of data.columns.get(status) ?? []) records.push({ doc, blocked: false });
  }
  for (const doc of data.blocked) records.push({ doc, blocked: true });
  return records;
}
function taskFilterKey(filter) {
  switch (filter.kind) {
    case "all":
      return "all";
    case "blocked":
      return "blocked";
    default:
      return `${filter.kind}:${filter.value}`;
  }
}
function taskFilterLabel(filter) {
  switch (filter.kind) {
    case "all":
      return "all tickets";
    case "blocked":
      return "blocked";
    case "status":
      return filter.value;
    case "priority":
      return filter.value === "none" ? "no priority" : `${filter.value} priority`;
    case "tag":
      return `#${filter.value}`;
    case "assignee":
      return `@${filter.value}`;
  }
}
function taskMatchesQuery(doc, query) {
  const normalized = query.trim().toLowerCase();
  if (normalized === "") return true;
  const haystack = [
    doc.meta.id,
    doc.meta.title,
    doc.meta.status,
    doc.meta.assignee ?? "",
    doc.meta.priority ?? "",
    ...doc.meta.tags,
    doc.body,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(normalized);
}
function taskMatchesFilter(record, filter) {
  const { doc, blocked } = record;
  switch (filter.kind) {
    case "all":
      return true;
    case "blocked":
      return blocked;
    case "status":
      return !blocked && doc.meta.status === filter.value;
    case "priority":
      return (doc.meta.priority ?? "none") === filter.value;
    case "tag":
      return doc.meta.tags.includes(filter.value);
    case "assignee":
      return doc.meta.assignee === filter.value;
  }
}
function filterCount(records, filter, query) {
  return records.filter(
    (record) => taskMatchesQuery(record.doc, query) && taskMatchesFilter(record, filter),
  ).length;
}
function taskFilterItems(data, query) {
  const records = boardRecords(data);
  const items = [
    {
      key: "all",
      label: "all",
      count: filterCount(records, { kind: "all" }, query),
      filter: { kind: "all" },
    },
  ];
  if (data.blocked.length > 0) {
    items.push({
      key: "blocked",
      label: "blocked",
      count: filterCount(records, { kind: "blocked" }, query),
      filter: { kind: "blocked" },
    });
  }
  for (const status of data.statuses) {
    const filter = { kind: "status", value: status };
    items.push({
      key: taskFilterKey(filter),
      label: status,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  for (const priority of ["high", "medium", "low", "none"]) {
    const filter = { kind: "priority", value: priority };
    items.push({
      key: taskFilterKey(filter),
      label: priority === "none" ? "no priority" : `${priority} priority`,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  const tags = new Set();
  const assignees = new Set();
  for (const record of records) {
    for (const tag of record.doc.meta.tags) tags.add(tag);
    if (record.doc.meta.assignee !== null) assignees.add(record.doc.meta.assignee);
  }
  for (const tag of [...tags]
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, TASK_FILTER_ITEM_LIMIT)) {
    const filter = { kind: "tag", value: tag };
    items.push({
      key: taskFilterKey(filter),
      label: `#${tag}`,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  for (const assignee of [...assignees]
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, TASK_FILTER_ITEM_LIMIT)) {
    const filter = { kind: "assignee", value: assignee };
    items.push({
      key: taskFilterKey(filter),
      label: `@${assignee}`,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  return items;
}
function filteredBoard(data, filter, query) {
  const columns = new Map();
  for (const status of data.statuses) {
    columns.set(
      status,
      (data.columns.get(status) ?? []).filter(
        (doc) => taskMatchesQuery(doc, query) && taskMatchesFilter({ doc, blocked: false }, filter),
      ),
    );
  }
  return {
    statuses: data.statuses,
    columns,
    blocked: data.blocked.filter(
      (doc) => taskMatchesQuery(doc, query) && taskMatchesFilter({ doc, blocked: true }, filter),
    ),
    skipped: data.skipped,
  };
}
function interactiveColumn(
  status,
  tasks,
  width,
  columnIndex,
  selectedColumn,
  selectedRow,
  maxCards,
  rowOffset,
  columnOffset,
  context,
  paint,
  select,
  open,
) {
  const rule = paint("dim", "-".repeat(Math.max(1, width)));
  if (tasks.length === 0) {
    return [
      paint("mdHeading", padKanbanLine(`${status.toUpperCase()}  0`, width)),
      rule,
      paint("dim", padKanbanLine("no tickets", width)),
    ];
  }
  const visible = Math.max(1, Math.min(maxCards, tasks.length));
  const start = Math.max(
    0,
    Math.min(selectedRow - Math.floor(visible / 2), tasks.length - visible),
  );
  const end = Math.min(tasks.length, start + visible);
  const range = tasks.length > visible ? ` · ${start + 1}-${end}` : "";
  const header = paint(
    "mdHeading",
    padKanbanLine(`${status.toUpperCase()}  ${tasks.length}${range}`, width),
  );
  const lines = [header, rule];
  for (let row = start; row < end; row += 1) {
    const task = tasks[row];
    if (task === undefined) continue;
    const cardStart = lines.length;
    lines.push(
      ...renderTaskTicket(
        task,
        width,
        columnIndex === selectedColumn && row === selectedRow,
        paint,
      ),
    );
    context?.publish({
      id: `task-${task.meta.id}`,
      column: columnOffset,
      row: rowOffset + cardStart,
      width: Math.max(1, width),
      height: KANBAN_CARD_ROWS - 1,
      handlePointer: (intent) => {
        if (intent.kind === "hover") select(columnIndex, row);
        else if (intent.kind === "activate") open(task.meta.id);
        else if (intent.kind === "scroll") select(columnIndex, Math.max(0, row + intent.delta));
        else if (intent.kind === "dismiss") select(columnIndex, row);
      },
    });
  }
  if (start > 0 || end < tasks.length) {
    const below = tasks.length - end;
    const above = start;
    const remaining =
      above > 0 && below > 0
        ? `+${above} above · +${below} below`
        : above > 0
          ? `+${above} above`
          : `+${below} below`;
    lines.push(paint("dim", padKanbanLine(remaining, width)));
  }
  return lines;
}
function ticketCount(data) {
  return data.statuses.reduce(
    (count, status) => count + (data.columns.get(status)?.length ?? 0),
    data.blocked.length,
  );
}
/** Interactive multi-column board used by the bare `/tasks` command. */
export function createTaskKanbanBoard(data, done, optionsInput = {}) {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color, text) => text);
  const sourceData = () => options.readData?.() ?? data;
  let renderSnapshot;
  const boardData = () => renderSnapshot ?? sourceData();
  let filter = { kind: "all" };
  let searchQuery = "";
  let searchMode = false;
  let filterMenuOpen = false;
  let focus = "board";
  const initialData = sourceData();
  let selectedColumn = initialData.statuses.findIndex(
    (status) => (initialData.columns.get(status)?.length ?? 0) > 0,
  );
  if (selectedColumn < 0) selectedColumn = 0;
  let selectedRow = 0;
  let sidebarIndex = 0;
  let closed = false;
  const finish = (action) => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const currentBoard = () => filteredBoard(boardData(), filter, searchQuery);
  const sidebarItems = () => taskFilterItems(boardData(), searchQuery);
  const clampSidebarIndex = (items) => {
    sidebarIndex = Math.max(0, Math.min(sidebarIndex, Math.max(0, items.length - 1)));
  };
  const filterKey = () => taskFilterKey(filter);
  const alignSidebar = () => {
    const items = sidebarItems();
    const active = items.findIndex((item) => item.key === filterKey());
    if (active >= 0) sidebarIndex = active;
    clampSidebarIndex(items);
    return items;
  };
  const resetSelection = () => {
    const view = currentBoard();
    const first = view.statuses.findIndex((status) => (view.columns.get(status)?.length ?? 0) > 0);
    selectedColumn = first < 0 ? 0 : first;
    selectedRow = 0;
  };
  const tasksFor = (column) => {
    const view = currentBoard();
    const status = view.statuses[column];
    return status === undefined ? [] : (view.columns.get(status) ?? []);
  };
  const select = (column, row) => {
    const tasks = tasksFor(column);
    if (tasks.length === 0) return;
    const nextRow = Math.max(0, Math.min(row, tasks.length - 1));
    if (column === selectedColumn && nextRow === selectedRow) return;
    selectedColumn = column;
    selectedRow = nextRow;
    requestRender();
  };
  const current = () => tasksFor(selectedColumn)[selectedRow];
  const moveVertical = (delta) => {
    const tasks = tasksFor(selectedColumn);
    if (tasks.length === 0) return;
    const next = selectedRow + delta;
    select(selectedColumn, next < 0 ? tasks.length - 1 : next >= tasks.length ? 0 : next);
  };
  const moveHorizontal = (delta) => {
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
  const open = (id, mode = "view") => {
    if (options.openTicket !== undefined) options.openTicket(id, mode);
    else finish({ kind: "show", id });
  };
  const selectPointer = (column, row) => select(column, row);
  const setFilter = (next) => {
    filter = next;
    resetSelection();
    alignSidebar();
    requestRender();
  };
  const openFilterMenu = () => {
    filterMenuOpen = true;
    focus = "sidebar";
    alignSidebar();
    requestRender();
  };
  const moveFilterMenu = (delta) => {
    const items = sidebarItems();
    if (items.length === 0) return;
    clampSidebarIndex(items);
    sidebarIndex = (sidebarIndex + delta + items.length) % items.length;
    requestRender();
  };
  const activateFilterMenu = () => {
    const items = sidebarItems();
    clampSidebarIndex(items);
    const item = items[sidebarIndex];
    if (item === undefined) return;
    setFilter(item.filter);
    filterMenuOpen = false;
    focus = "board";
  };
  const updateSearch = (next) => {
    searchQuery = next;
    resetSelection();
    alignSidebar();
    requestRender();
  };
  const resetFilters = () => {
    filter = { kind: "all" };
    updateSearch("");
  };
  const renderLegend = (width) => {
    if (!fullScreen && options.framed === true) return [];
    const segments =
      width < 60
        ? ["↑↓", "←→", "enter", "/ search", "f filters", "q close"]
        : KANBAN_LEGEND_SEGMENTS;
    const lines = wrapBoardLegend(width, segments);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  };
  const renderColumns = (width, budget, context, view, minimumColumn) => {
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
        handlePointer: (intent) => {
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
    const lines = [];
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
  const renderFilterMenu = (width, budget, context) => {
    const inner = Math.max(1, Math.floor(width));
    const limit = Math.max(1, Math.floor(budget));
    const items = sidebarItems();
    clampSidebarIndex(items);
    const lines = [
      paint("mdHeading", padKanbanLine("filter by · ↑↓ move · enter apply · esc close", inner)),
    ];
    const visible = Math.min(items.length, Math.max(1, limit - 2));
    const start = Math.max(
      0,
      Math.min(sidebarIndex - Math.floor(visible / 2), items.length - visible),
    );
    const end = Math.min(items.length, start + visible);
    for (let index = start; index < end && lines.length < limit - 1; index += 1) {
      const item = items[index];
      if (item === undefined) continue;
      const active = item.key === filterKey();
      const selected = index === sidebarIndex;
      const marker = selected ? ">" : active ? "·" : " ";
      const row = lines.length;
      const text = `${marker} ${item.label} ${item.count}`;
      lines.push(paint(selected || active ? "accent" : "text", padKanbanLine(text, inner)));
      context?.publish({
        id: `task-filter-${item.key}`,
        column: 0,
        row,
        width: inner,
        height: 1,
        handlePointer: (intent) => {
          if (intent.kind === "hover") {
            sidebarIndex = index;
            requestRender();
          } else if (intent.kind === "activate") {
            sidebarIndex = index;
            activateFilterMenu();
          } else if (intent.kind === "scroll") {
            moveFilterMenu(intent.delta < 0 ? -1 : 1);
          }
        },
      });
    }
    if (start > 0 || end < items.length) {
      const remaining = `${start > 0 ? `+${start} above` : ""}${start > 0 && end < items.length ? " · " : ""}${end < items.length ? `+${items.length - end} below` : ""}`;
      if (lines.length < limit) lines.push(paint("dim", padKanbanLine(remaining, inner)));
    }
    return lines.slice(0, limit);
  };
  const renderFilterButton = (width, context, view) => {
    const inner = Math.max(1, Math.floor(width));
    const shown = ticketCount(view);
    const total = ticketCount(boardData());
    const marker = focus === "sidebar" ? ">" : " ";
    const text = `${marker} [ filters ] ${taskFilterLabel(filter)} · ${shown}/${total}`;
    const line = paint(focus === "sidebar" ? "accent" : "muted", padKanbanLine(text, inner));
    context?.publish({
      id: "task-filter-button",
      column: 0,
      row: 0,
      width: inner,
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "hover") {
          focus = "sidebar";
          requestRender();
        } else if (intent.kind === "activate") {
          openFilterMenu();
        } else if (intent.kind === "scroll") {
          openFilterMenu();
          moveFilterMenu(intent.delta < 0 ? -1 : 1);
        }
      },
    });
    return [line];
  };
  const renderBoardBody = (width, budget, context) => {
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
          ...renderFilterMenu(width, menuRows, context?.offset(boardBudget)),
          ...renderFilterButton(width, context?.offset(boardBudget + menuRows), view),
        ]
      : renderFilterButton(width, context?.offset(boardBudget), view);
    return [...board.slice(0, boardBudget), ...controls].slice(0, Math.max(1, budget));
  };
  const renderSearchBar = (width, shown, total, context) => {
    const inner = Math.max(1, Math.floor(width));
    const value = searchQuery === "" ? "type / to search" : searchQuery;
    const hint = searchMode ? "enter apply · esc cancel" : `${shown}/${total} tickets · / search`;
    const line = `${searchMode ? ">" : " "} search  ${value} · ${hint}`;
    context?.publish({
      id: "task-search",
      column: 0,
      row: 0,
      width: inner,
      height: 1,
      handlePointer: (intent) => {
        if (intent.kind === "activate") {
          filterMenuOpen = false;
          searchMode = true;
          focus = "board";
          requestRender();
        }
      },
    });
    return [paint(searchMode ? "accent" : "muted", padKanbanLine(line, inner))];
  };
  const renderSurface = (width, rows, context) => {
    renderSnapshot = sourceData();
    try {
      const availableWidth = Math.max(1, Math.floor(width));
      const viewportRows = taskBoardViewportRows(rows);
      const view = currentBoard();
      const total = ticketCount(boardData());
      const shown = ticketCount(view);
      const searchBar = renderSearchBar(availableWidth, shown, total, context);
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
  const handleInput = (dataKey) => {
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
  const cancelClaim = {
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
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") handleInput(event.data);
    },
  };
  return {
    inputLayer,
    cancelClaim,
    render: (width, context) => renderSurface(width, taskBoardViewportRows(), context),
    renderViewport: (width, rows, context) => renderSurface(width, rows, context),
    handleInput,
    invalidate() {
      requestRender();
    },
  };
}
/** Centered ticket detail surface; actions return to the board's existing flows. */
export function createTaskModal(doc, blocking, done, fg, options = {}) {
  let closed = false;
  let scrollOffset = 0;
  const requestRender = options.requestRender ?? (() => undefined);
  const finish = (action) => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const actions = [
    { kind: "edit", label: "e edit" },
    { kind: "move", label: "m move" },
    { kind: "assign", label: "a assign" },
  ];
  const bodyLines = doc.body.trim() === "" ? ["(no description)"] : doc.body.split("\n");
  const bodyViewport = () => {
    const rows =
      typeof process.stdout.rows === "number" && Number.isFinite(process.stdout.rows)
        ? Math.max(1, Math.floor(process.stdout.rows))
        : 40;
    return Math.max(6, Math.floor(rows * MODAL_VIEWPORT_FRACTION) - 11);
  };
  const scroll = (delta) => {
    const maximum = Math.max(0, bodyLines.length - bodyViewport());
    const next = Math.max(0, Math.min(scrollOffset + delta, maximum));
    if (next === scrollOffset) return;
    scrollOffset = next;
    requestRender();
  };
  const render = (width, context) => {
    const inner = Math.max(1, width);
    const meta = [
      `${doc.meta.status} · ${priorityLabel(doc.meta.priority)}`,
      doc.meta.assignee === null ? "unassigned" : `@${doc.meta.assignee}`,
      doc.meta.tags.length === 0 ? "no tags" : doc.meta.tags.map((tag) => `#${tag}`).join(" "),
    ];
    const lines = [];
    if (options.showIdentity !== false) lines.push(fg("accent", doc.meta.id));
    lines.push(
      fg("mdHeading", truncateTaskText(doc.meta.title, inner, "…")),
      "",
      fg("muted", truncateTaskText(meta.join("  ·  "), inner, "…")),
    );
    if (blocking.length > 0) {
      lines.push(fg("warning", truncateTaskText(`blocked by: ${blocking.join(", ")}`, inner, "…")));
    }
    lines.push("", fg("dim", "-".repeat(inner)), fg("muted", "description"));
    const maxBody = bodyViewport();
    const start = Math.max(0, Math.min(scrollOffset, Math.max(0, bodyLines.length - maxBody)));
    scrollOffset = start;
    const end = Math.min(bodyLines.length, start + maxBody);
    const scrollHint = [
      start > 0 ? `↑ ${start} more lines` : "",
      end < bodyLines.length ? `↓ ${bodyLines.length - end} more lines` : "",
    ]
      .filter((hint) => hint !== "")
      .join(" · ");
    lines.push(fg("dim", scrollHint));
    const bodyStart = lines.length;
    for (let index = start; index < end; index += 1) {
      const raw = bodyLines[index] ?? "";
      lines.push(raw.trim() === "" ? "" : fg("text", truncateTaskText(raw, inner, "…")));
    }
    context?.publish({
      id: "task-modal-body",
      column: 0,
      row: bodyStart,
      width: inner,
      height: Math.max(1, end - start),
      handlePointer: (intent) => {
        if (intent.kind === "scroll") scroll(intent.delta);
      },
    });
    lines.push("", fg("muted", truncateTaskText("e edit  m move  a assign", inner, "…")));
    const actionRow = lines.length - 1;
    let column = 0;
    for (const action of actions) {
      const labelWidth = visibleWidth(action.label);
      if (column < inner && labelWidth > 0) {
        context?.publish({
          id: `task-modal-${action.kind}`,
          column,
          row: actionRow,
          width: Math.min(labelWidth, inner - column),
          height: 1,
          handlePointer: (intent) => {
            if (intent.kind === "activate") finish({ kind: action.kind });
          },
        });
      }
      column += labelWidth + 2;
    }
    return clampLines(lines, inner);
  };
  const cancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };
  const inputLayer = {
    pointerPolicy: "full",
    handleInput: (event) => {
      if (event.type === "key") {
        if (event.data === "q" || event.data === "\x1b") finish(undefined);
        else if (event.data === "\x1b[A" || event.data === "\x1b[OA" || event.data === "k")
          scroll(-1);
        else if (event.data === "\x1b[B" || event.data === "\x1b[OB" || event.data === "j")
          scroll(1);
        else if (event.data === "\x1b[5~") scroll(-bodyViewport());
        else if (event.data === "\x1b[6~") scroll(bodyViewport());
        else if (event.data === "e" || event.data === "m" || event.data === "a") {
          finish({
            kind: event.data === "e" ? "edit" : event.data === "m" ? "move" : "assign",
          });
        }
      }
    },
  };
  const handleInput = (data) => {
    inputLayer.handleInput({ type: "key", data });
  };
  return {
    inputLayer,
    cancelClaim,
    render,
    handleInput,
    invalidate() {
      requestRender();
    },
  };
}
/**
 * Render the Kanban to a plain-text block (non-TUI `/tasks board` and headless
 * dumps). No hint row: this text lands in a transcript, where no key is live.
 */
function boardText(store) {
  return renderKanban(buildBoard(store), 80, PLAIN_STYLE, { hint: false }).join("\n");
}
/**
 * Bind the host seams a task op may need. Git runs through `api.exec`, so the
 * host owns and records the process; the confirm answers false when there is
 * no dialog-capable UI, because the tool is model-reachable and an
 * unattended run must not be read as a yes.
 */
function taskHost(api, ctx) {
  return {
    exec: (command, args, options) => api.exec(command, args, options),
    confirm: async (title, message) => (ctx.hasUI ? ctx.ui.confirm(title, message) : false),
  };
}
export default function (api) {
  api.registerTool({
    name: "tasks",
    label: "Tasks",
    description:
      "Shared markdown task board for approved /plan groups and standalone tasks " +
      "(repo-agnostic: in-repo tasks/ or .ordna source if present, else a per-repo store under " +
      "~/.sypi). Approved /plan steps keep a plan:<slug> tag. tasks " +
      "op:list|show|create|move|assign|commit|reconcile. Ids are prefix-agnostic " +
      "(T-/MEM-/J-…); blocked tasks (unmet depends_on) are hidden from list. reconcile flags " +
      "tasks shipped-but-open (in git log) or diverged from the committed board. Use /tasks board " +
      "for the human Kanban.",
    parameters: taskParameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      try {
        const store = openStore(ctx.cwd);
        const text = await runTaskOperation(store, params, taskHost(api, ctx));
        return { content: [{ type: "text", text }], details: { op: params.op } };
      } catch (error) {
        return {
          content: [{ type: "text", text: error.message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });
  api.registerCommand("tasks", {
    description:
      "shared task board for /plan groups: /tasks board|list|show|create|move|assign|commit",
    handler: async (args, ctx) => {
      const tokens = args
        .trim()
        .split(/\s+/)
        .filter((token) => token !== "");
      const [sub, ...rest] = tokens;
      if (sub === "help") {
        ctx.ui.notify(TASKS_USAGE, "info");
        return;
      }
      if (sub === "board") {
        // The shared editable Kanban; plain text when headless.
        try {
          const store = openStore(ctx.cwd);
          if (ctx.mode !== "tui" || !ctx.hasUI) {
            ctx.ui.notify(boardText(store), "info");
            return;
          }
          await runBoard(store, ctx);
        } catch (error) {
          ctx.ui.notify(error.message, "warning");
        }
        return;
      }
      if (sub === undefined) {
        if (!ctx.hasUI) {
          ctx.ui.notify(TASKS_USAGE, "info");
          return;
        }
        try {
          await runBoard(openStore(ctx.cwd), ctx);
        } catch (error) {
          ctx.ui.notify(error.message, "warning");
        }
        return;
      }
      try {
        const params = taskCommandParams(sub, parseTaskArgs(rest));
        const store = openStore(ctx.cwd);
        ctx.ui.notify(await runTaskOperation(store, params, taskHost(api, ctx)), "info");
      } catch (error) {
        ctx.ui.notify(error.message, "warning");
      }
    },
  });
}
