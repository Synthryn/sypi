import { cut, tone, type Item, type Tone } from "./models.ts";
import type { ItemView, ListView, Opened, PipelineView, What } from "./session.ts";
import { mark, wordOf } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string; selected?: boolean }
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
  readonly project: string;
  readonly what: What;
  readonly opened: Opened | undefined;
  /** What the person has typed in the comment field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  readonly config: {
    panelRows: number;
    comments: number;
    textChars: number;
    destinations: readonly unknown[];
  };
}

export const IDLE =
  "Use /gitlab to see merge requests, issues and pipelines of this project; /gitlab issues, /gitlab pipelines, /gitlab !12, /gitlab #7 or /gitlab group/name.";
/** The most bytes the comment field takes; the text sent is capped by MAX_BODY. */
export const COMPOSE_BYTES = 8000;
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const ID_BYTES = 240;
const FILES_SHOWN = 8;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, icon?: string, selected?: boolean): Node => ({
  kind: "button",
  nodeId,
  label: clipLine(label, 200),
  ...(icon === undefined ? {} : { icon }),
  ...(selected === undefined ? {} : { selected }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clipLine(label, 200),
  children,
});
const badges = (nodeId: string, items: { label: string; tone: Tone }[], drawn: Drawn): Node =>
  drawn.badges
    ? { kind: "badges", nodeId, items }
    : text(nodeId, items.map((entry) => entry.label).join("  ·  "));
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
const glyph = (status: string) =>
  ({ success: "✓", failed: "✗", running: "…", pending: "…", canceled: "–", manual: "▶" })[status] ??
  "·";

const STATES: Readonly<Record<What, readonly [string, string][]>> = {
  merge_request: [
    ["opened", "Open"],
    ["merged", "Merged"],
    ["closed", "Closed"],
    ["all", "All"],
  ],
  issue: [
    ["opened", "Open"],
    ["closed", "Closed"],
    ["all", "All"],
  ],
  pipeline: [
    ["", "All"],
    ["failed", "Failed"],
    ["running", "Running"],
    ["success", "Passed"],
  ],
};
const TABS: readonly [What, string][] = [
  ["merge_request", "Merge requests"],
  ["issue", "Issues"],
  ["pipeline", "Pipelines"],
];

function rowMeta(entry: Item): string {
  const parts = [entry.state, entry.author && `@${entry.author}`, entry.updated];
  if (entry.pipeline) parts.push(`${glyph(entry.pipeline.status)} ${entry.pipeline.status}`);
  if (entry.draft) parts.unshift("draft");
  return parts.filter(Boolean).join(" · ");
}

function listNode(view: ListView, rows: number): Node[] {
  const open = view.what === "pipeline" ? view.pipelines : view.items;
  const body: Node[] =
    open.length === 0
      ? [text("empty", `No ${wordOf(view.what)}s${view.filter ? ` (${view.filter})` : ""}.`)]
      : view.what === "pipeline"
        ? view.pipelines
            .slice(0, rows)
            .map((entry, at) =>
              group(`row-${at}`, "", [
                button(`open:${at}`, `${glyph(entry.status)} #${entry.id} ${entry.ref}`),
                text(`row-${at}-meta`, `${entry.status} · ${entry.sha} · ${entry.created}`),
              ]),
            )
        : view.items
            .slice(0, rows)
            .map((entry, at) =>
              group(`row-${at}`, "", [
                button(`open:${at}`, `${mark(entry.kind, entry.iid)} ${entry.title}`),
                text(`row-${at}-meta`, rowMeta(entry)),
              ]),
            );
  const hidden = open.length - Math.min(open.length, rows) + (view.more ? 1 : 0);
  const states = group(
    "states",
    "",
    STATES[view.what].map(([value, label]) =>
      button(`state:${value}`, label, undefined, value === view.filter),
    ),
  );
  return [
    ...body,
    ...(hidden > 0
      ? [
          text(
            "more",
            `… ${hidden}${view.more ? "+" : ""} more not shown; /gitlab ${view.what === "pipeline" ? "pipelines" : view.what === "issue" ? "issues" : "mrs"} narrows by state.`,
          ),
        ]
      : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
      : []),
    states,
  ];
}

function itemNode(
  view: ItemView,
  drawn: Drawn,
  config: View["config"],
  compose: string,
  chars: number,
): Node {
  const { item } = view;
  const added = view.files.reduce((sum, file) => sum + file.added, 0);
  const removed = view.files.reduce((sum, file) => sum + file.removed, 0);
  const merge = item.kind === "merge_request";
  // Two short lines instead of one long one: a phone shows about 40 columns.
  const change = [
    `${item.source} → ${item.target}`,
    item.files && `${item.files} files`,
    `+${added} −${removed}${view.filesPartial ? "+" : ""}`,
  ].filter(Boolean);
  const who = [item.author && `@${item.author}`, item.updated, item.labels.join(", ")].filter(
    Boolean,
  );
  const tags: { label: string; tone: Tone }[] = [
    { label: item.state, tone: tone(item.state) },
    ...(item.draft ? [{ label: "Draft", tone: "warning" as const }] : []),
    ...(item.pipeline
      ? [{ label: `Pipeline ${item.pipeline.status}`, tone: tone(item.pipeline.status) }]
      : []),
    ...(item.conflicts ? [{ label: "Conflicts", tone: "danger" as const }] : []),
  ];
  const files = view.files.slice(0, FILES_SHOWN);
  return group("opened", `${mark(item.kind, item.iid)} ${item.title}`, [
    // Actions lead, Back last of them: the client draws the first button as primary.
    ...browse(item.url),
    ...(item.pipeline
      ? [button(`pipeline:${item.pipeline.id}`, `Pipeline #${item.pipeline.id}`)]
      : []),
    button("back", "Back"),
    badges("opened-badges", tags, drawn),
    ...(merge ? [text("opened-change", clipLine(change.join("  ·  "), 400))] : []),
    text("opened-facts", clipLine(who.join("  ·  "), 400)),
    text("opened-body", cut(item.description.trim() || "(no description)", chars)),
    ...(files.length > 0
      ? [
          text(
            "files",
            [
              ...files.map((file) => `${clipLine(file.path, 80)}  +${file.added} −${file.removed}`),
              ...(view.files.length > files.length || view.filesPartial ? ["…"] : []),
            ].join("\n"),
          ),
        ]
      : []),
    ...view.notes
      .slice(-config.comments)
      .map((entry, at) =>
        group(`note-${at}`, `@${entry.author} · ${entry.when}`, [
          text(`note-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(item.comments > view.notes.length
      ? [text("notes-more", `… ${item.comments - view.notes.length} earlier comments not shown`)]
      : []),
    {
      kind: "input",
      nodeId: "compose",
      label: "Comment",
      value: compose,
      maxBytes: COMPOSE_BYTES,
      multiline: true,
      rows: 3,
    },
  ]);
}

function pipelineNode(view: PipelineView, drawn: Drawn, rows: number): Node {
  const { pipeline } = view;
  const shown = view.jobs.slice(0, Math.max(rows, 4));
  return group("opened", `Pipeline #${pipeline.id}`, [
    ...browse(pipeline.url),
    button("back", "Back"),
    badges("opened-badges", [{ label: pipeline.status, tone: tone(pipeline.status) }], drawn),
    text(
      "opened-facts",
      [
        pipeline.ref,
        pipeline.sha,
        view.by && `@${view.by}`,
        view.duration > 0 ? `${view.duration} s` : "",
        pipeline.created,
      ]
        .filter(Boolean)
        .join("  ·  "),
    ),
    ...(shown.length === 0 ? [text("empty", "No jobs listed.")] : []),
    ...shown.map((entry, at) =>
      group(`job-${at}`, `${glyph(entry.status)} ${entry.name}`, [
        text(
          `job-${at}-meta`,
          `${entry.stage} · ${entry.status}${entry.optional ? " · allowed to fail" : ""}`,
        ),
        ...(entry.status === "failed" ? [button(`retry:${at}`, "Retry", "redo")] : []),
      ]),
    ),
    ...(view.jobs.length > shown.length || view.more
      ? [text("jobs-more", "… more jobs not shown")]
      : []),
  ]);
}

function build(view: View, rows: number, comments: number, chars: number): Node[] {
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clipLine(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact text GitLab will receive, not a summary.
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Post", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const { opened } = view;
  if (opened?.kind === "item")
    nodes.push(itemNode(opened, view.drawn, { ...view.config, comments }, view.compose, chars));
  else if (opened?.kind === "pipeline") nodes.push(pipelineNode(opened, view.drawn, rows));
  else {
    nodes.push(
      text("project", view.project ? `GitLab · ${view.project}` : "GitLab · no project"),
      group(
        "tabs",
        "",
        TABS.map(([what, label]) => button(`tab:${what}`, label, undefined, what === view.what)),
      ),
    );
    if (opened?.kind === "list") nodes.push(...listNode(opened, rows));
    else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
  }
  nodes.push(button("refresh", "Refresh", "refresh"));
  return nodes;
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  if (view.config.destinations.length === 0)
    return [
      group("connect", "Connect GitLab", [
        text(
          "connect-why",
          "Browse merge requests, issues and pipelines, and comment with your approval. Connect with a personal access token.",
        ),
        button("client:connect:api", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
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
