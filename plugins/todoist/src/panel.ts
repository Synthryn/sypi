import { clip, cut, due, flag, priorityTone, short, type Task, type Tone } from "./models.ts";
import type {
  Completed,
  Listing,
  Opened,
  ProjectList,
  LabelList,
  TaskList,
  TaskView,
} from "./session.ts";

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
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] };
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
  /** What the person has typed in the main field. */
  readonly compose: string;
  /** The due string the next new task gets. */
  readonly quickDue: string;
  readonly completed: readonly Completed[];
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  /** The clock for due dates, in ms since the epoch. */
  readonly now: number;
  readonly config: { panelRows: number; comments: number; textChars: number };
}

export const IDLE =
  "Use /todoist to see today's Todoist tasks; /todoist upcoming, /todoist projects and /todoist labels list the rest, /todoist <task id> opens a task.";
/** The most bytes a field takes; what is sent is capped by the writes. */
export const FIELD_BYTES = 8000;
/** The fields the panel sends: the new-task or comment field, the due string for the next new task, and the open task's name and due date. */
export const FIELDS = ["compose", "quick-due", "edit-content", "edit-due"];
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const ID_BYTES = 240;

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
const badges = (nodeId: string, items: { label: string; tone: Tone }[], drawn: Drawn): Node[] =>
  items.length === 0
    ? []
    : [
        drawn.badges
          ? { kind: "badges", nodeId, items }
          : text(nodeId, items.map((entry) => entry.label).join("  ·  ")),
      ];
/** An input; a value longer than the host takes is left out rather than cut, so a submit never saves half a title. */
const field = (nodeId: string, label: string, value: string, max = 2000, lines = 0): Node => ({
  kind: "input",
  nodeId,
  label,
  value: Buffer.byteLength(value) <= max ? value : "",
  maxBytes: max,
  ...(lines > 0 ? { multiline: true as const, rows: lines } : {}),
});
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
const mark = (found: Task) => `${found.done ? "✓" : "○"} ${found.content || found.id}`;

/** The tags of a task, loudest first: due date (red when overdue), priority (p1 red, p2 amber, p3 blue), project. */
function tags(found: Task, now: number, project: string): { label: string; tone: Tone }[] {
  const when = due(found, now);
  return [
    ...(when ? [{ label: when.label, tone: when.tone }] : []),
    ...(found.priority > 1
      ? [{ label: flag(found.priority), tone: priorityTone(found.priority) }]
      : []),
    ...(project ? [{ label: clip(project, 40), tone: "info" as const }] : []),
  ];
}

const TABS = [
  ["today", "Today"],
  ["upcoming", "Upcoming"],
  ["projects", "Projects"],
  ["labels", "Labels"],
] as const;
const tabOf = (opened: Opened | undefined) =>
  opened?.kind === "projects" || opened?.kind === "labels"
    ? opened.kind
    : opened?.kind === "tasks" &&
        (opened.source.kind === "today" || opened.source.kind === "upcoming")
      ? opened.source.kind
      : undefined;

/** The rows from `from`, and the "more" line and Prev/Next buttons around them. */
function window(view: Listing, total: number, rows: number, shownRows: Node[]): Node[] {
  const hidden = Math.max(0, total - view.from - rows);
  const buttons = [
    ...(view.from > 0 ? [button("prev", "‹ Prev")] : []),
    ...(hidden > 0 ? [button("next", "Next ›")] : []),
  ];
  return [
    ...shownRows,
    ...(hidden > 0 ? [text("more", `… ${hidden} more`)] : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
      : []),
    ...(buttons.length === 0
      ? []
      : [group("pages", `Page ${Math.floor(view.from / Math.max(1, rows)) + 1}`, buttons)]),
  ];
}

const EMPTY: Record<string, string> = {
  today: "Nothing due today. Enjoy it, or add a task below.",
  upcoming: "Nothing coming up. Add a task with a due date below.",
  project: "No active tasks in this project.",
  label: "No active tasks with this label.",
};

function taskList(view: TaskList, rows: number, v: View): Node[] {
  const { source } = view;
  const shown = view.tasks.slice(view.from, view.from + rows);
  const body =
    view.tasks.length === 0
      ? [text("empty", EMPTY[source.kind] ?? "")]
      : shown.map((found, at) =>
          group(`row-${at}`, "", [
            button(`open:${view.from + at}`, mark(found)),
            ...badges(
              `row-${at}-tags`,
              tags(found, v.now, view.names[found.projectId] ?? ""),
              v.drawn,
            ),
          ]),
        );
  const drill = source.kind === "project" || source.kind === "label";
  return [
    ...(drill
      ? [
          button("back", "Back"),
          text("source", source.kind === "project" ? source.project.name : `@${source.label.name}`),
        ]
      : []),
    ...window(view, view.tasks.length, rows, body),
  ];
}

function projectList(view: ProjectList, rows: number): Node[] {
  const body =
    view.projects.length === 0
      ? [text("empty", "No projects.")]
      : view.projects
          .slice(view.from, view.from + rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${view.from + at}`, found.name || found.id),
              ...(found.favorite || found.color
                ? [
                    text(
                      `row-${at}-meta`,
                      [found.favorite && "favourite", found.color].filter(Boolean).join(" · "),
                    ),
                  ]
                : []),
            ]),
          );
  return window(view, view.projects.length, rows, body);
}

function labelList(view: LabelList, rows: number): Node[] {
  const body =
    view.labels.length === 0
      ? [text("empty", "No labels.")]
      : view.labels
          .slice(view.from, view.from + rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${view.from + at}`, `@${found.name || found.id}`),
              ...(found.color ? [text(`row-${at}-meta`, found.color)] : []),
            ]),
          );
  return window(view, view.labels.length, rows, body);
}

function taskNode(view: TaskView, v: View, comments: number, chars: number): Node {
  const { task: found } = view;
  const status = found.done ? [{ label: "complete", tone: "success" as const }] : [];
  return group("opened", found.content || found.id, [
    // Navigation and the changes lead: below the description they would be a long scroll away.
    button("back", "Back"),
    ...browse(found.url),
    button(found.done ? "reopen" : "complete", found.done ? "Reopen" : "Complete"),
    group(
      "prio",
      "Priority",
      [1, 2, 3, 4].map((p) => button(`prio:${p}`, found.priority === 5 - p ? `● p${p}` : `p${p}`)),
    ),
    ...badges(
      "opened-badges",
      [
        ...status,
        ...tags(found, v.now, view.project),
        ...found.labels
          .slice(0, 3)
          .map((label) => ({ label: `@${clip(label, 30)}`, tone: "neutral" as const })),
      ],
      v.drawn,
    ),
    ...(found.dueString ? [text("opened-due", `Due: ${found.dueString}`)] : []),
    ...(found.description ? [text("notes", cut(found.description, chars))] : []),
    ...view.comments
      .slice(-comments)
      .map((entry, at) =>
        group(`comment-${at}`, short(entry.when), [
          text(`comment-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(view.moreComments ? [text("comments-more", "… earlier comments not shown")] : []),
    field("edit-content", "Rename", found.content),
    field("edit-due", "Due (tomorrow 5pm, every mon, no date)", found.dueString),
    field("compose", "Comment", v.compose, FIELD_BYTES, 3),
  ]);
}

function build(view: View, rows: number, comments: number, chars: number): Node[] {
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact body Todoist will receive, not a summary.
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Approve", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const { opened } = view;
  if (opened?.kind === "task") nodes.push(taskNode(opened, view, comments, chars));
  else {
    const active = tabOf(opened);
    nodes.push(
      group(
        "tabs",
        "Todoist",
        TABS.map(([tab, label]) => button(`tab:${tab}`, tab === active ? `● ${label}` : label)),
      ),
    );
    if (opened?.kind === "tasks") {
      nodes.push(field("compose", "New task", view.compose, FIELD_BYTES));
      nodes.push(...taskList(opened, rows, view));
    } else if (opened?.kind === "projects") nodes.push(...projectList(opened, rows));
    else if (opened?.kind === "labels") nodes.push(...labelList(opened, rows));
    else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
    if (opened?.kind === "tasks") {
      if (view.completed.length > 0)
        nodes.push(
          group(
            "completed",
            "Completed here",
            view.completed
              .slice(0, 3)
              .map((one, at) => button(`undo:${at}`, `Reopen: ${one.content || one.id}`)),
          ),
        );
      nodes.push(
        field("quick-due", "Due for the next new task (tomorrow 5pm)", view.quickDue, 400),
      );
    }
  }
  nodes.push(button("refresh", "Refresh", "refresh"));
  return nodes;
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  let { panelRows: rows, comments, textChars: chars } = view.config;
  for (;;) {
    const children = build(view, rows, comments, chars);
    const nodes = children.reduce((sum, node) => sum + count(node), 0);
    if (
      (nodes <= MAX_NODES && Buffer.byteLength(JSON.stringify(children)) <= MAX_BYTES) ||
      (rows <= 1 && comments <= 1 && chars <= 100)
    )
      return children;
    rows = Math.max(1, rows >> 1);
    comments = Math.max(1, comments >> 1);
    chars = Math.max(100, chars >> 1);
  }
}
