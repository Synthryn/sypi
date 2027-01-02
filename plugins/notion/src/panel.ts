import type { Hit } from "./api.ts";
import { pieces, toMarkdown, type Segment } from "./markdown.ts";
import type { Compose, OpenDatabase, OpenPage } from "./session.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";
import { MAX_MARKDOWN } from "./writes.ts";

type Tone = "neutral" | "info" | "success" | "warning" | "danger";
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
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "code"; nodeId: string; language: string; text: string }
  | {
      kind: "table";
      nodeId: string;
      columns: { label: string; align: "left" }[];
      rows: string[][];
    };
export type NodeKind = Node["kind"];

/** Which optional node kinds the client draws; the others become plain text. */
export interface Drawn {
  readonly badges: boolean;
  readonly code: boolean;
  readonly table: boolean;
}

export const TOO_LONG = "Nothing was sent: the change is too long to show, split it.";
export const IDLE =
  "Search Notion with /notion <words>, open a page or database with /notion <link>, query one with /notion db <link> <property>=<value>.";
/** The Markdown a draft may hold: what one approval card shows whole; longer content goes through the model's tools in parts. */
export const DRAFT_BYTES = MAX_MARKDOWN;
/** A published view stays well under the 16 KiB the host allows a table, and so under every other cap. */
const PART_BYTES = 12000;
const PIECE_CHARS = 2500;
const PART_NODES = 16;
const TABLE_BYTES = 8000;
const ID_BYTES = 240;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, icon?: string): Node => ({
  kind: "button",
  nodeId,
  label: clipLine(label, 200),
  ...(icon === undefined ? {} : { icon }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clipLine(label, 200),
  children,
});
const input = (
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
const badges = (nodeId: string, items: { label: string; tone: Tone }[], drawn: Drawn): Node =>
  drawn.badges
    ? { kind: "badges", nodeId, items }
    : text(nodeId, items.map((item) => item.label).join("  ·  "));

/** The node kinds a tree uses; the host requires a view to declare exactly these. */
export function interactionsOf(nodes: readonly Node[]): NodeKind[] {
  const kinds = new Set<NodeKind>(["group"]);
  const walk = (list: readonly Node[]) => {
    for (const node of list) {
      kinds.add(node.kind);
      if (node.kind === "group") walk(node.children);
    }
  };
  walk(nodes);
  return [...kinds];
}

/** The longest prefix of `value` that fits `bytes` bytes. */
export function fit(value: string, bytes: number): string {
  let out = value;
  while (Buffer.byteLength(out) > bytes) out = out.slice(0, Math.floor(out.length * 0.9));
  return out;
}

const bytes = (node: Node) => Buffer.byteLength(JSON.stringify(node));
const label = (value: string, at: number) => clipLine(value, 120) || `Column ${at + 1}`;

function tableNode(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
): Node {
  const names = columns.slice(0, 8).map(label);
  const body = rows.map((row) => names.map((_, at) => clipLine(row[at] ?? "", 200)));
  if (!drawn.table)
    return text(nodeId, toMarkdown([{ kind: "table", header: true, columns: names, rows: body }]));
  return {
    kind: "table",
    nodeId,
    columns: names.map((name) => ({ label: name, align: "left" as const })),
    rows: body.slice(0, 64),
  };
}

/** A table cut to the rows that fit `TABLE_BYTES`, and how many were left out. */
function fitTable(
  nodeId: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  drawn: Drawn,
): { node: Node; hidden: number } {
  let shown = Math.min(rows.length, 64);
  let node = tableNode(nodeId, columns, rows.slice(0, shown), drawn);
  while (shown > 0 && bytes(node) > TABLE_BYTES) {
    shown = Math.floor(shown * 0.8);
    node = tableNode(nodeId, columns, rows.slice(0, shown), drawn);
  }
  return { node, hidden: rows.length - shown };
}

function segmentNode(segment: Segment, nodeId: string, drawn: Drawn): Node {
  if (segment.kind === "text") return text(nodeId, segment.text);
  if (segment.kind === "code")
    return drawn.code
      ? { kind: "code", nodeId, language: segment.language.slice(0, 64), text: segment.text }
      : text(nodeId, toMarkdown([segment]));
  return tableNode(nodeId, segment.columns, segment.rows, drawn);
}

/** A page's content split into parts that each fit one published view. */
export function parts(segments: readonly Segment[], drawn: Drawn): Segment[][] {
  const flat: Segment[] = [];
  for (const segment of segments) {
    if (segment.kind === "table") {
      const { hidden, node } = fitTable("t", segment.columns, segment.rows, drawn);
      const kept = node.kind === "table" ? node.rows.length : segment.rows.length - hidden;
      flat.push({ ...segment, rows: segment.rows.slice(0, kept) });
      if (hidden > 0)
        flat.push({ kind: "text", text: `… ${hidden} more table rows are not shown.` });
    } else
      for (const piece of pieces(segment.text, PIECE_CHARS))
        flat.push(
          segment.kind === "text" ? { kind: "text", text: piece } : { ...segment, text: piece },
        );
  }
  const out: Segment[][] = [];
  let current: Segment[] = [];
  let size = 0;
  for (const segment of flat) {
    const used = bytes(segmentNode(segment, "s", drawn)) + 20;
    if (current.length > 0 && (size + used > PART_BYTES || current.length >= PART_NODES)) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(segment);
    size += used;
  }
  if (current.length > 0 || out.length === 0) out.push(current);
  return out;
}

interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
}
export interface View {
  readonly notice: string;
  readonly query: string;
  readonly hits: readonly Hit[] | undefined;
  readonly opened: OpenPage | OpenDatabase | undefined;
  readonly compose: Compose | undefined;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  /** Whether a `parent` setting names where `/notion new` puts a page. */
  readonly canCreate: boolean;
  /** False until the package has a destination to reach Notion with. */
  readonly connected: boolean;
}

function copyLink(url: string): Node[] {
  const nodeId = `client:copy:${url}`;
  return url !== "" && Buffer.byteLength(nodeId) <= ID_BYTES ? [button(nodeId, "Copy link")] : [];
}

function pageNode(open: OpenPage, drawn: Drawn): Node {
  const { doc } = open;
  const shown = open.parts[open.part] ?? [];
  const nav: Node[] =
    open.parts.length > 1
      ? [
          text("part", `Part ${open.part + 1} of ${open.parts.length}`),
          ...(open.part > 0 ? [button("prev", "Previous")] : []),
          ...(open.part < open.parts.length - 1 ? [button("next", "Next")] : []),
        ]
      : [];
  return group("opened", doc.title, [
    badges(
      "opened-badges",
      [
        { label: "Page", tone: "info" },
        ...(doc.edited ? [{ label: `Edited ${doc.edited}`, tone: "neutral" as const }] : []),
        ...(doc.partial ? [{ label: "Partly read", tone: "warning" as const }] : []),
      ],
      drawn,
    ),
    // Actions lead, the main one first (the client draws the first button as primary) and Back last.
    button("append", "Append"),
    button("create-here", "New subpage"),
    ...copyLink(doc.url),
    button("close", "Back"),
    ...(doc.meta.length > 0
      ? [
          text(
            "opened-meta",
            clipLine(doc.meta.map(([key, value]) => `${key}: ${value}`).join("  ·  "), 600),
          ),
        ]
      : []),
    ...(shown.length === 0 ? [text("empty", "This page has no content.")] : []),
    ...shown.map((segment, at) => segmentNode(segment, `seg-${at}`, drawn)),
    ...(doc.partial
      ? [
          text(
            "partial",
            "Not all of the page was read (block limit, nesting or the host's size cap).",
          ),
        ]
      : []),
    ...nav,
  ]);
}

function databaseNode(open: OpenDatabase, drawn: Drawn): Node {
  const { doc } = open;
  const { node, hidden } = fitTable(
    "rows",
    doc.columns,
    doc.rows.map((row) => row.cells),
    drawn,
  );
  return group("opened", doc.title, [
    badges(
      "opened-badges",
      [
        { label: "Database", tone: "info" },
        { label: `${doc.rows.length}${doc.more ? "+" : ""} rows`, tone: "neutral" },
        ...(doc.truncated ? [{ label: "Partly read", tone: "warning" as const }] : []),
      ],
      drawn,
    ),
    button("create-here", "New row"),
    ...copyLink(doc.url),
    button("close", "Back"),
    text(
      "filter",
      doc.narrowed ? `Filter: ${clipLine(doc.narrowed, 300)}` : "No filter: the latest edits.",
    ),
    ...(doc.rows.length === 0 ? [text("empty", "No rows match.")] : [node]),
    ...(hidden > 0 ? [text("hidden", `… ${hidden} more rows are not shown.`)] : []),
    ...(doc.rows.length === 0
      ? []
      : [
          group(
            "row-list",
            "Open a row",
            doc.rows
              .slice(0, Math.min(12, doc.rows.length - hidden))
              .map((row, at) =>
                group(`row-${at}`, "", [button(`row:${at}`, row.title || "Untitled")]),
              ),
          ),
        ]),
    input("db-prop", "Filter property", open.property, 400),
    input("db-value", "Equals or contains", open.value, 400),
    button("db-apply", "Filter", "search"),
    button("db-clear", "Clear filter"),
  ]);
}

function composeNode(draft: Compose): Node {
  const where = draft.target?.title ?? "the default parent";
  return group(
    "compose",
    draft.mode === "append" ? `Append to ${where}` : `New page under ${where}`,
    [
      text(
        "compose-help",
        "Write Markdown; a heading, lists, to-dos, code, a table or a quote each become a Notion block. Nothing is sent until you press Post on the preview.",
      ),
      ...(draft.mode === "create" ? [input("c-title", "Title", draft.title, 400)] : []),
      input("c-body", "Content (Markdown)", draft.body, DRAFT_BYTES, 8),
      button("stage", "Preview"),
      button("client:selection:notion", "Paste selection"),
      button("client:clipboard:notion", "Paste clipboard"),
      button("cancel", "Cancel"),
    ],
  );
}

/** The panel's children: notices and approvals first, then the draft, the open page or database, or the search. */
export function panelChildren(view: View): Node[] {
  if (!view.connected)
    return [
      group("connect", "Connect Notion", [
        text(
          "connect-why",
          "Search, read and add to pages and databases, with your approval. Connect with your integration token.",
        ),
        button("client:connect:api https://api.notion.com notion", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clipLine(view.notice, 600)));
  // One card at a time: two cards of the largest text would not fit the view.
  for (const entry of view.waiting.slice(0, 1))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Post", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  if (view.waiting.length > 1)
    nodes.push(text("more-waiting", `${view.waiting.length - 1} more changes wait for an answer.`));
  const head = nodes.length;
  // A draft that was just previewed leaves the view: the form's height would keep the card off screen in a scrolled
  // dock. The draft stays in the session and comes back when the card is answered.
  if (view.compose && view.waiting.length > 0)
    nodes.push(
      text("compose-held", "Your draft is kept; it returns when you answer the card above."),
    );
  else if (view.compose) nodes.push(composeNode(view.compose));
  else if (view.opened)
    nodes.push(
      view.opened.kind === "page"
        ? pageNode(view.opened, view.drawn)
        : databaseNode(view.opened, view.drawn),
    );
  else {
    nodes.push(
      input("q", "Search Notion", fit(view.query, 400), 400),
      button("search", "Search", "search"),
    );
    if (view.hits === undefined) {
      if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
    } else if (view.hits.length === 0)
      nodes.push(text("empty", "Nothing found. Is the page shared with the integration?"));
    else
      nodes.push(
        group(
          "results",
          `Results (${view.hits.length})`,
          // One group a result: a run of buttons would wrap into a row and keep only the first one's words.
          view.hits
            .slice(0, 20)
            .map((hit, at) =>
              group(`hit-${at}`, "", [
                button(`open:${at}`, hit.title),
                text(`hit-${at}-meta`, `${hit.kind}${hit.edited ? `  ·  ${hit.edited}` : ""}`),
              ]),
            ),
        ),
      );
    if (view.canCreate) nodes.push(button("new", "New page"));
    nodes.push(
      button("client:insert:Save a summary of this conversation to Notion", "Save conversation"),
    );
  }
  // A waiting approval outranks everything else: when the page behind it would not fit the view, it is left out.
  const all = nodes.slice(0, 32);
  return view.waiting.length > 0 &&
    bytes({ kind: "group", nodeId: "n", label: "", children: all }) > 15000
    ? all.slice(0, head)
    : all;
}
