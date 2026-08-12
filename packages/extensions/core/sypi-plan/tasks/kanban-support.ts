import { type RenderContext, visibleWidth } from "@synthryn/sypi-tui";
import type { TaskDoc } from "./frontmatter.ts";
import type { BoardData } from "./store.ts";
import {
  KANBAN_CARD_ROWS,
  TASK_FILTER_ITEM_LIMIT,
  truncateTaskText,
  type Fg,
} from "./surface-shared.ts";

function taskPriorityMark(priority: string | null): string {
  if (priority === "high") return "!!";
  if (priority === "medium") return "!";
  return "";
}

function taskProgress(body: string): string | undefined {
  let total = 0;
  let complete = 0;
  for (const match of body.matchAll(/^- \[([ xX])\]/gm)) {
    total += 1;
    if (match[1]?.toLowerCase() === "x") complete += 1;
  }
  return total === 0 ? undefined : `${complete}/${total}`;
}

function taskCardMeta(doc: TaskDoc): string {
  const parts: string[] = [];
  if (doc.meta.assignee !== null) parts.push(`@${doc.meta.assignee}`);
  for (const tag of doc.meta.tags.slice(0, 3)) parts.push(`#${tag}`);
  const progress = taskProgress(doc.body);
  if (progress !== undefined) parts.push(progress);
  if (doc.meta.depends_on.length > 0) {
    parts.push(`${doc.meta.depends_on.length} dep${doc.meta.depends_on.length === 1 ? "" : "s"}`);
  }
  return parts.length === 0 ? "" : parts.join(" · ");
}

export function padKanbanLine(line: string, width: number): string {
  const shown = truncateTaskText(line, Math.max(1, width), "…");
  return `${shown}${" ".repeat(Math.max(0, width - visibleWidth(shown)))}`;
}

function renderTaskTicket(doc: TaskDoc, width: number, selected: boolean, paint: Fg): string[] {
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

export type TaskFilter =
  | { readonly kind: "all" }
  | { readonly kind: "blocked" }
  | { readonly kind: "status"; readonly value: string }
  | { readonly kind: "priority"; readonly value: string }
  | { readonly kind: "tag"; readonly value: string }
  | { readonly kind: "assignee"; readonly value: string };

export interface TaskFilterItem {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly filter: TaskFilter;
}

interface BoardRecord {
  readonly doc: TaskDoc;
  readonly blocked: boolean;
}

function boardRecords(data: BoardData): BoardRecord[] {
  const records: BoardRecord[] = [];
  for (const status of data.statuses) {
    for (const doc of data.columns.get(status) ?? []) records.push({ doc, blocked: false });
  }
  for (const doc of data.blocked) records.push({ doc, blocked: true });
  return records;
}

export function taskFilterKey(filter: TaskFilter): string {
  switch (filter.kind) {
    case "all":
      return "all";
    case "blocked":
      return "blocked";
    default:
      return `${filter.kind}:${filter.value}`;
  }
}

export function taskFilterLabel(filter: TaskFilter): string {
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

function taskMatchesQuery(doc: TaskDoc, query: string): boolean {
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

function taskMatchesFilter(record: BoardRecord, filter: TaskFilter): boolean {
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

function filterCount(records: readonly BoardRecord[], filter: TaskFilter, query: string): number {
  return records.filter(
    (record) => taskMatchesQuery(record.doc, query) && taskMatchesFilter(record, filter),
  ).length;
}

export function taskFilterItems(data: BoardData, query: string): TaskFilterItem[] {
  const records = boardRecords(data);
  const items: TaskFilterItem[] = [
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
    const filter: TaskFilter = { kind: "status", value: status };
    items.push({
      key: taskFilterKey(filter),
      label: status,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  for (const priority of ["high", "medium", "low", "none"]) {
    const filter: TaskFilter = { kind: "priority", value: priority };
    items.push({
      key: taskFilterKey(filter),
      label: priority === "none" ? "no priority" : `${priority} priority`,
      count: filterCount(records, filter, query),
      filter,
    });
  }

  const tags = new Set<string>();
  const assignees = new Set<string>();
  for (const record of records) {
    for (const tag of record.doc.meta.tags) tags.add(tag);
    if (record.doc.meta.assignee !== null) assignees.add(record.doc.meta.assignee);
  }
  for (const tag of [...tags]
    .toSorted((a, b) => a.localeCompare(b))
    .slice(0, TASK_FILTER_ITEM_LIMIT)) {
    const filter: TaskFilter = { kind: "tag", value: tag };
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
    const filter: TaskFilter = { kind: "assignee", value: assignee };
    items.push({
      key: taskFilterKey(filter),
      label: `@${assignee}`,
      count: filterCount(records, filter, query),
      filter,
    });
  }
  return items;
}

export function filteredBoard(data: BoardData, filter: TaskFilter, query: string): BoardData {
  const columns = new Map<string, TaskDoc[]>();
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
  status: string,
  tasks: readonly TaskDoc[],
  width: number,
  columnIndex: number,
  selectedColumn: number,
  selectedRow: number,
  maxCards: number,
  rowOffset: number,
  columnOffset: number,
  context: RenderContext | undefined,
  paint: Fg,
  select: (column: number, row: number) => void,
  open: (id: string) => void,
): string[] {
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
  const lines: string[] = [header, rule];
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
      handlePointer: (intent): void => {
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

export function ticketCount(data: BoardData): number {
  return data.statuses.reduce(
    (count, status) => count + (data.columns.get(status)?.length ?? 0),
    data.blocked.length,
  );
}
