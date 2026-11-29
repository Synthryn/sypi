import { clip, cut, due, short, type Task, type Tone } from "./models.ts";
import type { Listing, Opened, ProjectList, TaskList, TaskView } from "./session.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | {
      kind: "input";
      nodeId: string;
      label: string;
      value: string;
      maxBytes: number;
      multiline: true;
      rows: number;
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
  /** What the person has typed in the field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  /** The clock for due dates, in ms since the epoch. */
  readonly now: number;
  readonly config: { panelRows: number; subtasks: number; comments: number; textChars: number };
}

export const IDLE =
  "Use /asana to see your open Asana tasks; /asana projects lists the projects, /asana 1200000000000001 opens a task.";
/** The most bytes the field takes; what is sent is capped by the writes. */
export const COMPOSE_BYTES = 8000;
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
const mark = (found: Task) => `${found.done ? "✓" : "○"} ${found.name || found.gid}`;

/** The tags of a task, loudest first: due date (red when overdue), then its projects. */
function tags(found: Task, now: number): { label: string; tone: Tone }[] {
  const when = due(found.dueOn, found.done, now);
  return [
    ...(when ? [{ label: when.label, tone: when.tone }] : []),
    ...found.projects
      .slice(0, 2)
      .map((label) => ({ label: clip(label, 40), tone: "info" as const })),
  ];
}

const TABS = [
  ["tasks", "My tasks"],
  ["projects", "Projects"],
] as const;
const tabOf = (opened: Opened | undefined) =>
  opened?.kind === "projects"
    ? "projects"
    : opened?.kind === "tasks" && !opened.project
      ? "tasks"
      : undefined;

/** Prev and Next, when the list has more than one page. */
function pages(view: Listing): Node[] {
  const buttons = [
    ...(view.trail.length > 0 ? [button("prev", "‹ Prev")] : []),
    ...(view.next === "" ? [] : [button("next", "Next ›")]),
  ];
  return buttons.length === 0 ? [] : [group("pages", `Page ${view.trail.length + 1}`, buttons)];
}
const cutNote = (view: Listing): Node[] =>
  view.truncated
    ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
    : [];

function taskList(view: TaskList, rows: number, v: View): Node[] {
  const body =
    view.tasks.length === 0
      ? [
          text(
            "empty",
            view.project ? "No incomplete tasks in this project." : "Nothing assigned to you.",
          ),
        ]
      : view.tasks
          .slice(0, rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${at}`, mark(found)),
              ...badges(`row-${at}-tags`, tags(found, v.now), v.drawn),
            ]),
          );
  const hidden = view.tasks.length - Math.min(view.tasks.length, rows);
  return [
    ...(view.project ? [button("back", "Back"), text("project", view.project.name)] : []),
    ...body,
    ...(hidden > 0 ? [text("more", `… ${hidden} more not shown`)] : []),
    ...cutNote(view),
    ...pages(view),
  ];
}

function projectList(view: ProjectList, rows: number): Node[] {
  const body =
    view.projects.length === 0
      ? [text("empty", "No projects.")]
      : view.projects
          .slice(0, rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${at}`, found.name || found.gid),
              ...(found.owner || found.color
                ? [text(`row-${at}-meta`, [found.owner, found.color].filter(Boolean).join(" · "))]
                : []),
            ]),
          );
  const hidden = view.projects.length - Math.min(view.projects.length, rows);
  return [
    ...body,
    ...(hidden > 0 ? [text("more", `… ${hidden} more not shown`)] : []),
    ...cutNote(view),
    ...pages(view),
  ];
}

function taskNode(
  view: TaskView,
  v: View,
  subtasks: number,
  comments: number,
  chars: number,
): Node {
  const { task: found } = view;
  const status = found.done ? { label: "complete", tone: "success" as const } : undefined;
  return group("opened", found.name || found.gid, [
    // Navigation and the changes lead: below the notes they would be a long scroll away.
    button("back", "Back"),
    ...browse(found.url),
    button(found.done ? "reopen" : "complete", found.done ? "Reopen" : "Complete"),
    ...badges("opened-badges", [...(status ? [status] : []), ...tags(found, v.now)], v.drawn),
    ...(found.assignee || found.parent
      ? [
          text(
            "opened-facts",
            [found.assignee, found.parent && `in ${found.parent}`].filter(Boolean).join("  ·  "),
          ),
        ]
      : []),
    ...(found.notes ? [text("notes", cut(found.notes, chars))] : []),
    ...view.subtasks.slice(0, subtasks).map((one, at) => button(`sub:${at}`, mark(one))),
    ...(view.moreSubtasks ? [text("subtasks-more", "… more subtasks not shown")] : []),
    ...view.comments
      .slice(-comments)
      .map((entry, at) =>
        group(`comment-${at}`, `${entry.author} · ${short(entry.when)}`, [
          text(`comment-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(view.moreComments ? [text("comments-more", "… earlier comments not shown")] : []),
    compose("Comment", v.compose),
  ]);
}
const compose = (label: string, value: string): Node => ({
  kind: "input",
  nodeId: "compose",
  label,
  value,
  maxBytes: COMPOSE_BYTES,
  multiline: true,
  rows: 3,
});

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
        // The exact body Asana will receive, not a summary.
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
        "Asana",
        TABS.map(([tab, label]) => button(`tab:${tab}`, tab === active ? `● ${label}` : label)),
      ),
    );
    if (opened?.kind === "tasks") nodes.push(...taskList(opened, rows, view));
    else if (opened?.kind === "projects") nodes.push(...projectList(opened, rows));
    else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
    if (opened?.kind === "tasks") nodes.push(compose("New task", view.compose));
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
