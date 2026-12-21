import type { Hit, Space } from "./api.ts";
import { toMarkdown, type Segment } from "./markdown.ts";
import type { Compose, OpenPage } from "./session.ts";
import { MAX_MARKDOWN } from "./writes.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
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

export const IDLE =
  "Search Confluence with /confluence <words>, open a page with /confluence <link>, list spaces with /confluence spaces.";
/** The Markdown a draft may hold: what one approval card shows whole. */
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

function pieces(value: string): string[] {
  const out: string[] = [];
  let current = "";
  const flush = () => {
    if (current !== "") out.push(current);
    current = "";
  };
  for (const line of value.split("\n")) {
    if (current.length + line.length + 1 > PIECE_CHARS) flush();
    for (let rest = line; ; rest = rest.slice(PIECE_CHARS)) {
      if (rest.length <= PIECE_CHARS) {
        current = current === "" ? rest : `${current}\n${rest}`;
        break;
      }
      flush();
      out.push(rest.slice(0, PIECE_CHARS));
    }
  }
  flush();
  return out;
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
      for (const piece of pieces(segment.text))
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

export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
}
export interface View {
  readonly notice: string;
  readonly connected: boolean;
  readonly query: string;
  readonly hits: readonly Hit[] | undefined;
  readonly spaces: readonly Space[] | undefined;
  readonly space: string;
  readonly opened: OpenPage | undefined;
  readonly compose: Compose | undefined;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
}

/** The buttons that copy the link or open it in the browser, run by the client. */
function linkButtons(url: string): Node[] {
  const copy = `client:copy:${url}`;
  const open = `client:open:${url}`;
  return url !== "" && Buffer.byteLength(open) <= ID_BYTES
    ? [button(copy, "Copy link"), button(open, "Open in browser")]
    : [];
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
        { label: doc.space ? `Page · ${doc.space}` : "Page", tone: "info" },
        ...(doc.edited ? [{ label: `Edited ${doc.edited}`, tone: "neutral" as const }] : []),
        ...(doc.partial ? [{ label: "Partly read", tone: "warning" as const }] : []),
      ],
      drawn,
    ),
    // Actions lead: on a long page Back and Append would otherwise sit below the whole body.
    button("close", "Back"),
    button("append", "Append"),
    button("create-here", "New subpage"),
    ...linkButtons(doc.url),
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
      ? [text("partial", "The host cut the page at its response size cap; the end is not shown.")]
      : []),
    ...nav,
  ]);
}

function composeNode(draft: Compose): Node {
  const where = draft.target?.title ?? "the top of the space";
  return group(
    "compose",
    draft.mode === "append" ? `Append to ${where}` : `New page under ${where}`,
    [
      text(
        "compose-help",
        "Write Markdown: headings, lists, to-dos, code, a table or a quote. Nothing is sent until you press Post on the preview.",
      ),
      ...(draft.mode === "create"
        ? [
            input("c-space", "Space key", draft.space, 100),
            input("c-title", "Title", draft.title, 800),
          ]
        : []),
      input("c-body", "Content (Markdown)", draft.body, DRAFT_BYTES, 8),
      button("stage", "Preview"),
      button("client:selection:confluence", "Paste selection"),
      button("client:clipboard:confluence", "Paste clipboard"),
      button("cancel", "Cancel"),
    ],
  );
}

function resultsNode(view: View): Node[] {
  const out: Node[] = [];
  if (view.spaces !== undefined)
    out.push(
      group(
        "space-list",
        `Spaces (${view.spaces.length})`,
        view.spaces
          .slice(0, 25)
          .map((space, at) =>
            group(`space-${at}`, "", [
              button(`space:${at}`, space.name),
              text(`space-${at}-meta`, `${space.key}${space.type ? `  ·  ${space.type}` : ""}`),
            ]),
          ),
      ),
    );
  else if (view.hits !== undefined)
    out.push(
      view.hits.length === 0
        ? text("empty", "Nothing found.")
        : group(
            "results",
            `Results (${view.hits.length})`,
            // One group a result: a run of buttons would wrap into a row and keep only the first one's words.
            view.hits
              .slice(0, 25)
              .map((hit, at) =>
                group(`hit-${at}`, "", [
                  button(`open:${at}`, hit.title),
                  text(`hit-${at}-meta`, [hit.space, hit.edited].filter(Boolean).join("  ·  ")),
                ]),
              ),
          ),
    );
  return out;
}

/** The panel's children: notices and approvals first, then the draft, the open page, or the search. */
export function panelChildren(view: View): Node[] {
  if (!view.connected)
    return [
      group("connect", "Connect Confluence", [
        text(
          "connect-why",
          "Search and read pages, and add to them with your approval. Connect with your Atlassian email and API token.",
        ),
        button("client:connect:api", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clipLine(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 2))
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Post", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  if (view.waiting.length > 2)
    head.push(text("more-waiting", `${view.waiting.length - 2} more changes wait for an answer.`));
  const body: Node[] = [];
  // A draft that was just previewed leaves the view: the form's height would keep the card off screen in a scrolled
  // dock. The draft stays in the session and comes back when the card is answered.
  if (view.compose && view.waiting.length > 0)
    body.push(
      text("compose-held", "Your draft is kept; it returns when you answer the card above."),
    );
  else if (view.compose) body.push(composeNode(view.compose));
  else if (view.opened) body.push(pageNode(view.opened, view.drawn));
  else {
    body.push(
      input("q", "Search Confluence", fit(view.query, 400), 400),
      button("search", "Search", "search"),
      button("spaces", "Spaces"),
      button("new", "New page"),
    );
    if (view.space !== "")
      body.push(
        text("in-space", `Only in space ${view.space}`),
        button("all-spaces", "All spaces"),
      );
    const found = resultsNode(view);
    if (found.length === 0 && view.waiting.length === 0) body.push(text("empty", IDLE));
    body.push(...found);
    body.push(
      button(
        "client:insert:Save a summary of this conversation to Confluence",
        "Save conversation",
      ),
    );
  }
  // A waiting approval outranks everything else: when the page behind it would not fit the view, it is left out.
  const all = [...head, ...body].slice(0, 32);
  return bytes({ kind: "group", nodeId: "n", label: "", children: all }) > 15000 && head.length > 0
    ? head
    : all;
}
