import { clip, cut, done, priorityTone, short, type Tag, type Task } from "./models.ts";
import type { Opened, TaskList, TaskView } from "./session.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
      multiline?: true;
      rows?: number;
    }
  | { kind: "group"; nodeId: string; label: string; children: Node[] }
  | { kind: "badges"; nodeId: string; items: Tag[] };
export type NodeKind = Node["kind"];

/** Which optional node kinds the client draws; badges become plain text without them. */
export interface Drawn {
  readonly badges: boolean;
}
export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
}
export interface View {
  readonly notice: string;
  readonly opened: Opened | undefined;
  /** Whether Back has somewhere to go. */
  readonly canGoBack: boolean;
  /** What the person has typed in the comment or new task field and the due date field. */
  readonly compose: string;
  readonly due: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  readonly config: { panelRows: number; subtasks: number; comments: number; textChars: number };
}

export const IDLE =
  "Use /clickup to see your open ClickUp tasks; /clickup workspaces browses spaces and lists, /clickup 86a1b2c3d opens a task.";
/** The most bytes the field takes; what is sent is capped by the writes. */
export const COMPOSE_BYTES = 8000;
export const DUE_BYTES = 32;
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const ID_BYTES = 240;

/** The quick due buttons: node id, label and days from today (`none` clears). */
export const QUICK_DUE = [
  ["due:0", "Today", 0],
  ["due:1", "Tomorrow", 1],
  ["due:7", "In a week", 7],
  ["due:none", "No date", -1],
] as const;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, icon?: string): Node => ({
  kind: "button",
  nodeId,
  label: clip(label, 200),
  ...(icon === undefined ? {} : { icon }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clip(label, 200),
  children,
});
const badges = (nodeId: string, items: Tag[], drawn: Drawn): Node[] =>
  items.length === 0
    ? []
    : [
        drawn.badges
          ? { kind: "badges", nodeId, items }
          : text(nodeId, items.map((entry) => entry.label).join("  ·  ")),
      ];
const count = (node: Node): number =>
  1 + (node.kind === "group" ? node.children.reduce((sum, child) => sum + count(child), 0) : 0);
const kindsOf = (node: Node): NodeKind[] => [
  node.kind,
  ...(node.kind === "group" ? node.children.flatMap(kindsOf) : []),
];
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export function interactionsOf(children: readonly Node[]): NodeKind[] {
  return [...new Set<NodeKind>(["group", ...children.flatMap(kindsOf)])];
}

/** A button that opens the link in the client's browser; https only, and only when the id is short enough. */
const browse = (url: string): Node[] => {
  const nodeId = `client:open:${url}`;
  return url.startsWith("https://") && Buffer.byteLength(nodeId) <= ID_BYTES
    ? [button(nodeId, "Open")]
    : [];
};
const mark = (found: Task) => `${done(found) ? "✓" : "○"} ${found.name || found.id}`;
const cap = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;

/** The tags of a task, loudest first: due date (red when overdue), its status, then a priority. */
function tags(found: Task): Tag[] {
  return [
    ...(found.due ? [found.due] : []),
    ...(found.status.name ? [{ label: clip(found.status.name, 30), tone: found.status.tone }] : []),
    ...(found.priority ? [{ label: cap(found.priority), tone: priorityTone(found.priority) }] : []),
  ];
}

const TABS = [
  ["mine", "My tasks"],
  ["browse", "Workspaces"],
] as const;
const tabOf = (opened: Opened | undefined) =>
  opened === undefined || opened.kind === "task"
    ? undefined
    : opened.kind === "tasks" && !opened.list
      ? "mine"
      : "browse";

/** Prev and Next, when the list has more than one page. */
function pages(view: TaskList): Node[] {
  const buttons = [
    ...(view.page > 0 ? [button("prev", "‹ Prev")] : []),
    ...(view.last ? [] : [button("next", "Next ›")]),
  ];
  return buttons.length === 0 ? [] : [group("pages", `Page ${view.page + 1}`, buttons)];
}
const rest = (hidden: number, truncated: boolean): Node[] => [
  ...(hidden > 0 ? [text("more", `… ${hidden} more not shown`)] : []),
  ...(truncated
    ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
    : []),
];
const back = (v: View): Node[] => (v.canGoBack ? [button("back", "Back")] : []);
/** One tappable row: its button and, below, a line of facts or tags. */
const row = (at: number, label: string, ...below: Node[]): Node =>
  group(`row-${at}`, "", [button(`open:${at}`, label), ...below]);

function taskList(view: TaskList, rows: number, v: View): Node[] {
  const body =
    view.tasks.length === 0
      ? [text("empty", view.list ? "No open tasks in this list." : "Nothing assigned to you.")]
      : view.tasks
          .slice(0, rows)
          .map((found, at) =>
            row(at, mark(found), ...badges(`row-${at}-tags`, tags(found), v.drawn)),
          );
  return [
    ...(view.list ? [...back(v), text("list", view.list.name)] : []),
    ...body,
    ...rest(view.tasks.length - Math.min(view.tasks.length, rows), view.truncated),
    ...pages(view),
  ];
}

/** The workspace, space and list rows: a name and, below it, what it holds. */
function browseList(view: Exclude<Opened, TaskList | TaskView>, rows: number, v: View): Node[] {
  const items: [string, string][] =
    view.kind === "teams"
      ? view.teams.map((one) => [one.name || one.id, ""])
      : view.kind === "spaces"
        ? view.spaces.map((one) => [one.name || one.id, ""])
        : view.lists.map((one) => [
            one.name || one.id,
            [one.folder, one.count >= 0 ? `${one.count} tasks` : ""].filter(Boolean).join(" · "),
          ]);
  const title =
    view.kind === "spaces"
      ? [text("where", view.team.name || "Spaces")]
      : view.kind === "lists"
        ? [text("where", view.space.name || "Lists")]
        : [];
  return [
    ...back(v),
    ...title,
    ...(items.length === 0
      ? [text("empty", view.kind === "teams" ? "No workspaces." : `No ${view.kind} here.`)]
      : items
          .slice(0, rows)
          .map(([name, facts], at) =>
            row(at, name, ...(facts ? [text(`row-${at}-meta`, facts)] : [])),
          )),
    ...rest(items.length - Math.min(items.length, rows), false),
  ];
}

const field = (
  nodeId: string,
  label: string,
  value: string,
  maxBytes: number,
  rows?: number,
): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes,
  ...(rows === undefined ? {} : { multiline: true as const, rows }),
});

function taskNode(
  view: TaskView,
  v: View,
  subtasks: number,
  comments: number,
  chars: number,
): Node {
  const { task: found } = view;
  const checks = found.checklists
    .filter((one) => one.items.length > 0)
    .flatMap((one) => [
      `${one.name || "Checklist"}`,
      ...one.items.map((item) => `${item.done ? "☑" : "☐"} ${item.name}`),
    ]);
  return group("opened", found.name || found.id, [
    // Navigation and the changes lead: below the description they would be a long scroll away.
    ...back(v),
    ...browse(found.url),
    ...badges("opened-badges", tags(found), v.drawn),
    ...(found.assignees.length > 0 || found.listName
      ? [
          text(
            "opened-facts",
            [found.assignees.join(", "), found.listName && `in ${found.listName}`]
              .filter(Boolean)
              .join("  ·  "),
          ),
        ]
      : []),
    ...(view.statuses.length > 0
      ? [
          group(
            "statuses",
            "Status",
            view.statuses
              .slice(0, 10)
              .map((one, at) =>
                button(`status:${at}`, `${one.name === found.status.name ? "● " : ""}${one.name}`),
              ),
          ),
        ]
      : []),
    group(
      "dues",
      "Due date",
      QUICK_DUE.map(([id, label]) => button(id, label)),
    ),
    field("due", "Due date (YYYY-MM-DD, or none)", v.due, DUE_BYTES),
    ...(found.description ? [text("notes", cut(found.description, chars))] : []),
    ...(checks.length > 0 ? [text("checklists", cut(checks.join("\n"), chars))] : []),
    ...found.subtasks.slice(0, subtasks).map((one, at) => button(`sub:${at}`, mark(one))),
    ...(found.subtasks.length > subtasks
      ? [text("subtasks-more", "… more subtasks not shown")]
      : []),
    ...view.comments
      .slice(-comments)
      .map((entry, at) =>
        group(`comment-${at}`, `${entry.author} · ${short(entry.when)}`, [
          text(`comment-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(view.moreComments ? [text("comments-more", "… earlier comments not shown")] : []),
    field("compose", "Comment", v.compose, COMPOSE_BYTES, 3),
  ]);
}

function build(
  view: View,
  rows: number,
  subtasks: number,
  comments: number,
  chars: number,
): Node[] {
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact body ClickUp will receive, not a summary.
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Approve", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const { opened } = view;
  if (opened?.kind === "task") nodes.push(taskNode(opened, view, subtasks, comments, chars));
  else {
    const active = tabOf(opened);
    nodes.push(
      group(
        "tabs",
        "ClickUp",
        TABS.map(([tab, label]) => button(`tab:${tab}`, tab === active ? `● ${label}` : label)),
      ),
    );
    if (opened?.kind === "tasks") nodes.push(...taskList(opened, rows, view));
    else if (opened) nodes.push(...browseList(opened, rows, view));
    else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
    if (opened?.kind === "tasks" && opened.list)
      nodes.push(field("compose", "New task", view.compose, COMPOSE_BYTES, 3));
  }
  nodes.push(button("refresh", "Refresh", "refresh"));
  return nodes;
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  let { panelRows: rows, subtasks, comments, textChars: chars } = view.config;
  for (;;) {
    const children = build(view, rows, subtasks, comments, chars);
    const nodes = children.reduce((sum, node) => sum + count(node), 0);
    if (
      (nodes <= MAX_NODES && Buffer.byteLength(JSON.stringify(children)) <= MAX_BYTES) ||
      (rows <= 1 && subtasks <= 1 && comments <= 1 && chars <= 100)
    )
      return children;
    rows = Math.max(1, rows >> 1);
    subtasks = Math.max(1, subtasks >> 1);
    comments = Math.max(1, comments >> 1);
    chars = Math.max(100, chars >> 1);
  }
}
