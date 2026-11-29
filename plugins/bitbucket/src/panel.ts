import { clip, cut, tone, type Pull, type Tone } from "./models.ts";
import type { ListView, Opened, PipelineView, PullView, What } from "./session.ts";
import { glyph } from "./tools.ts";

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
  readonly request: string;
  readonly preview: string;
}
export interface View {
  readonly notice: string;
  readonly repo: string;
  readonly workspace: string;
  readonly what: What;
  readonly opened: Opened | undefined;
  /** What the person has typed in the comment field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  readonly config: { panelRows: number; comments: number; textChars: number };
}

export const IDLE =
  "Use /bitbucket to see the pull requests of this repository; /bitbucket repos, /bitbucket pipelines, /bitbucket #12 or /bitbucket workspace/repo.";
/** The most bytes the comment field takes; the text sent is capped by MAX_BODY. */
export const COMPOSE_BYTES = 8000;
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const ID_BYTES = 240;
const FILES_SHOWN = 8;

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

const STATES: readonly [string, string][] = [
  ["open", "Open"],
  ["merged", "Merged"],
  ["declined", "Declined"],
];
const TABS: readonly [What, string][] = [
  ["repository", "Repos"],
  ["pull_request", "Pull requests"],
  ["pipeline", "Pipelines"],
];

/** Reviewer names, each approval marked `✓` before it (`±` for a request for changes): the client draws it as a chip. */
const names = (found: Pull) =>
  found.reviewers
    .map((who) => `${who.approved ? "✓ " : who.changes ? "± " : ""}${who.name}`)
    .join(" · ");

/** Up to three short lines (a phone shows about 40 columns): who and when, build and approvals, the reviewers. */
function pullMeta(entry: Pull): string {
  const reviewers = entry.reviewers.length;
  return [
    [entry.draft && "draft", entry.author && `@${entry.author}`, entry.updated]
      .filter(Boolean)
      .join(" · "),
    [
      entry.build && `Build ${glyph(entry.build)} ${entry.build}`,
      reviewers > 0 && `${entry.approvals}/${reviewers} approved`,
    ]
      .filter(Boolean)
      .join(" · "),
    reviewers > 0 ? names(entry) : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function listNode(view: ListView, rows: number): Node[] {
  const open: readonly unknown[] =
    view.what === "repository"
      ? view.repos
      : view.what === "pipeline"
        ? view.pipelines
        : view.pulls;
  const row = (at: number, label: string, meta: string): Node =>
    group(`row-${at}`, "", [button(`open:${at}`, label), text(`row-${at}-meta`, meta)]);
  let body: Node[];
  if (open.length === 0)
    body = [
      text(
        "empty",
        `No ${view.what === "pull_request" ? "pull request" : view.what}s${view.filter ? ` (${view.filter})` : ""}.`,
      ),
    ];
  else if (view.what === "repository")
    body = view.repos
      .slice(0, rows)
      .map((entry, at) =>
        row(
          at,
          entry.name,
          [entry.private ? "private" : "public", entry.language, entry.branch, entry.updated]
            .filter(Boolean)
            .join(" · "),
        ),
      );
  else if (view.what === "pipeline")
    body = view.pipelines
      .slice(0, rows)
      .map((entry, at) =>
        row(
          at,
          `${glyph(entry.status)} #${entry.id} ${entry.ref}`,
          [entry.status, entry.commit.slice(0, 8), entry.created, entry.by && `@${entry.by}`]
            .filter(Boolean)
            .join(" · "),
        ),
      );
  else
    body = view.pulls
      .slice(0, rows)
      .map((entry, at) => row(at, `#${entry.id} ${entry.title}`, pullMeta(entry)));
  const hidden = open.length - Math.min(open.length, rows);
  return [
    ...body,
    ...(hidden > 0 ? [text("more-hidden", `… ${hidden} more not shown`)] : []),
    ...(view.next ? [button("more", "Next page")] : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
      : []),
    ...(view.what === "pull_request"
      ? [
          group(
            "states",
            "",
            STATES.map(([value, label]) =>
              button(`state:${value}`, value === view.filter ? `● ${label}` : label),
            ),
          ),
        ]
      : []),
  ];
}

function pullNode(
  view: PullView,
  drawn: Drawn,
  config: View["config"],
  compose: string,
  chars: number,
): Node {
  const { pull } = view;
  const added = view.files.reduce((sum, file) => sum + file.added, 0);
  const removed = view.files.reduce((sum, file) => sum + file.removed, 0);
  const partial = view.filesTotal > view.files.length;
  // Two short lines instead of one long one: a phone shows about 40 columns.
  const change = [
    `${pull.source} → ${pull.destination}`,
    view.filesTotal > 0 && `${view.filesTotal} files`,
    view.files.length > 0 && `+${added} −${removed}${partial ? "+" : ""}`,
  ].filter(Boolean);
  const facts = [pull.author && `@${pull.author}`, pull.updated].filter(Boolean);
  const tags: { label: string; tone: Tone }[] = [
    { label: pull.state, tone: tone(pull.state) },
    ...(pull.draft ? [{ label: "Draft", tone: "warning" as const }] : []),
    ...(pull.build ? [{ label: `Build ${pull.build}`, tone: tone(pull.build) }] : []),
    ...(pull.reviewers.length > 0
      ? [
          {
            label: `${pull.approvals}/${pull.reviewers.length} approved`,
            tone:
              pull.approvals === pull.reviewers.length
                ? ("success" as const)
                : ("neutral" as const),
          },
        ]
      : []),
  ];
  const files = view.files.slice(0, FILES_SHOWN);
  const live = pull.state === "open";
  return group("opened", `#${pull.id} ${pull.title}`, [
    // Navigation and actions lead: below the description and the comments they would be a long scroll away.
    button("back", "Back"),
    ...browse(pull.url),
    ...(live
      ? [
          button("act:approve", "Approve"),
          button("act:unapprove", "Unapprove"),
          button("act:merge", "Merge"),
        ]
      : []),
    badges("opened-badges", tags, drawn),
    ...(pull.source ? [text("opened-change", clip(change.join("  ·  "), 400))] : []),
    text("opened-facts", clip(facts.join("  ·  "), 400)),
    ...(pull.reviewers.length > 0
      ? [text("opened-reviewers", clip(`Reviewers: ${names(pull)}`, 400))]
      : []),
    text("opened-body", cut(pull.description.trim() || "(no description)", chars)),
    ...(view.builds.length > 0
      ? [
          text(
            "builds",
            view.builds
              .slice(0, 6)
              .map(
                (entry) =>
                  `${clip(entry.name, 60)} · ${glyph(entry.status)} ${entry.status || "unknown"}`,
              )
              .join("\n"),
          ),
        ]
      : []),
    ...(files.length > 0
      ? [
          text(
            "files",
            [
              ...files.map((file) => `${clip(file.path, 80)}  +${file.added} −${file.removed}`),
              ...(view.files.length > files.length || partial ? ["…"] : []),
            ].join("\n"),
          ),
        ]
      : []),
    ...view.comments
      .slice(-config.comments)
      .map((entry, at) =>
        group(`note-${at}`, `@${entry.author} · ${entry.when}`, [
          text(`note-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(pull.comments > view.comments.length
      ? [text("notes-more", `… ${pull.comments - view.comments.length} earlier comments not shown`)]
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
  const shown = view.steps.slice(0, Math.max(rows, 4));
  return group("opened", `Pipeline #${pipeline.id}`, [
    button("back", "Back"),
    button("act:rerun", "Rerun"),
    badges(
      "opened-badges",
      [{ label: pipeline.status || "unknown", tone: tone(pipeline.status) }],
      drawn,
    ),
    text(
      "opened-facts",
      [
        pipeline.ref,
        pipeline.commit.slice(0, 8),
        pipeline.by && `@${pipeline.by}`,
        pipeline.duration > 0 ? `${pipeline.duration} s` : "",
        pipeline.created,
      ]
        .filter(Boolean)
        .join("  ·  "),
    ),
    ...(shown.length === 0 ? [text("empty", "No steps listed.")] : []),
    ...shown.map((entry, at) =>
      group(`step-${at}`, `${glyph(entry.status)} ${entry.name}`, [
        text(
          `step-${at}-meta`,
          [entry.status || "unknown", entry.duration > 0 ? `${entry.duration} s` : ""]
            .filter(Boolean)
            .join(" · "),
        ),
      ]),
    ),
    ...(view.steps.length > shown.length || view.more
      ? [text("steps-more", "… more steps not shown")]
      : []),
  ]);
}

function build(view: View, rows: number, comments: number, chars: number): Node[] {
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Confirm: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact request and the exact text or body Bitbucket will receive, not a summary.
        text(`write-${entry.id}-request`, entry.request),
        text(`write-${entry.id}-preview`, entry.preview),
        button(`send-${entry.id}`, "Send"),
        button(`discard-${entry.id}`, "Discard"),
      ]),
    );
  const { opened } = view;
  if (opened?.kind === "pull")
    nodes.push(pullNode(opened, view.drawn, { ...view.config, comments }, view.compose, chars));
  else if (opened?.kind === "pipeline") nodes.push(pipelineNode(opened, view.drawn, rows));
  else {
    nodes.push(
      text("repo", `Bitbucket · ${view.repo || view.workspace || "no repository"}`),
      group(
        "tabs",
        "",
        TABS.map(([what, label]) =>
          button(`tab:${what}`, what === view.what ? `● ${label}` : label),
        ),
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
  let { panelRows: rows, comments, textChars: chars } = view.config;
  // A group takes 32 children: the comments and the rows are capped so the fixed ones still fit.
  rows = Math.min(rows, 20);
  comments = Math.min(comments, 16);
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
