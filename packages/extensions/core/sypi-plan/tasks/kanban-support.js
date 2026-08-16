import { visibleWidth } from "@synthryn/sypi-tui";
import {
  KANBAN_CARD_ROWS,
  KANBAN_HEADER_ROWS,
  TASK_FILTER_ITEM_LIMIT,
  truncateTaskText,
} from "./surface-shared.js";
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
export function padKanbanLine(line, width) {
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
export function taskFilterKey(filter) {
  switch (filter.kind) {
    case "all":
      return "all";
    case "blocked":
      return "blocked";
    default:
      return `${filter.kind}:${filter.value}`;
  }
}
export function taskFilterLabel(filter) {
  switch (filter.kind) {
    case "all":
      return "all tickets";
    case "blocked":
      return "deps pending";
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
function increment(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}
export function taskFilterItems(data, query) {
  const records = boardRecords(data);
  const statuses = new Map();
  const priorities = new Map();
  const tagCounts = new Map();
  const assigneeCounts = new Map();
  const tags = new Set();
  const assignees = new Set();
  let matching = 0;
  let blocked = 0;
  for (const record of records) {
    for (const tag of record.doc.meta.tags) tags.add(tag);
    if (record.doc.meta.assignee !== null) assignees.add(record.doc.meta.assignee);
    if (!taskMatchesQuery(record.doc, query)) continue;
    matching += 1;
    if (record.blocked) blocked += 1;
    else increment(statuses, record.doc.meta.status);
    increment(priorities, record.doc.meta.priority ?? "none");
    for (const tag of new Set(record.doc.meta.tags)) increment(tagCounts, tag);
    if (record.doc.meta.assignee !== null) increment(assigneeCounts, record.doc.meta.assignee);
  }
  const items = [
    {
      key: "all",
      label: "all",
      count: matching,
      filter: { kind: "all" },
    },
  ];
  if (data.blocked.length > 0) {
    items.push({
      key: "blocked",
      label: "deps pending",
      count: blocked,
      filter: { kind: "blocked" },
    });
  }
  for (const status of data.statuses) {
    const filter = { kind: "status", value: status };
    items.push({
      key: taskFilterKey(filter),
      label: status,
      count: statuses.get(status) ?? 0,
      filter,
    });
  }
  for (const priority of ["high", "medium", "low", "none"]) {
    const filter = { kind: "priority", value: priority };
    items.push({
      key: taskFilterKey(filter),
      label: priority === "none" ? "no priority" : `${priority} priority`,
      count: priorities.get(priority) ?? 0,
      filter,
    });
  }
  for (const tag of [...tags]
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, TASK_FILTER_ITEM_LIMIT)) {
    const filter = { kind: "tag", value: tag };
    items.push({
      key: taskFilterKey(filter),
      label: `#${tag}`,
      count: tagCounts.get(tag) ?? 0,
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
      count: assigneeCounts.get(assignee) ?? 0,
      filter,
    });
  }
  return items;
}
export function filteredBoard(data, filter, query) {
  if (filter.kind === "blocked") {
    const status = "deps pending";
    return {
      statuses: [status],
      columns: new Map([[status, data.blocked.filter((doc) => taskMatchesQuery(doc, query))]]),
      blocked: [],
      skipped: data.skipped,
    };
  }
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
export function interactiveColumn(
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
  showOverflow = true,
  columnPosition,
) {
  const rule = paint("dim", "-".repeat(Math.max(1, width)));
  const position = columnPosition === undefined ? "" : ` · ${columnPosition}`;
  const columnLabel = `${status.toUpperCase()}  ${tasks.length}${position}`;
  context?.publish({
    id: `task-column-${columnIndex}`,
    column: columnOffset,
    row: rowOffset,
    width: Math.max(1, width),
    height: tasks.length === 0 ? KANBAN_HEADER_ROWS + 1 : KANBAN_HEADER_ROWS,
    activateOnRelease: true,
    handlePointer: (intent) => {
      if (intent.kind === "hover" || intent.kind === "activate" || intent.kind === "dismiss") {
        select(columnIndex, selectedRow);
      } else if (intent.kind === "scroll") {
        select(columnIndex, selectedRow + intent.delta);
      }
    },
  });
  if (tasks.length === 0) {
    return [
      paint("mdHeading", padKanbanLine(columnLabel, width)),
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
  const header = paint("mdHeading", padKanbanLine(`${columnLabel}${range}`, width));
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
      activateOnRelease: true,
      handlePointer: (intent) => {
        if (intent.kind === "hover") select(columnIndex, row);
        else if (intent.kind === "activate") open(task.meta.id);
        else if (intent.kind === "scroll") select(columnIndex, Math.max(0, row + intent.delta));
        else if (intent.kind === "dismiss") select(columnIndex, row);
      },
    });
  }
  if (showOverflow && (start > 0 || end < tasks.length)) {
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
export function collapsedColumn(
  status,
  tasks,
  width,
  columnIndex,
  rowOffset,
  context,
  paint,
  select,
) {
  context?.publish({
    id: `task-column-${columnIndex}`,
    column: 0,
    row: rowOffset,
    width: Math.max(1, width),
    height: 1,
    activateOnRelease: true,
    handlePointer: (intent) => {
      if (intent.kind === "hover" || intent.kind === "activate") {
        select(columnIndex, 0);
      } else if (intent.kind === "scroll") {
        select(columnIndex, Math.max(0, intent.delta));
      }
    },
  });
  return paint("dim", padKanbanLine(`+ ${status.toUpperCase()}  ${tasks.length}`, width));
}
export function ticketCount(data) {
  return data.statuses.reduce(
    (count, status) => count + (data.columns.get(status)?.length ?? 0),
    data.blocked.length,
  );
}
