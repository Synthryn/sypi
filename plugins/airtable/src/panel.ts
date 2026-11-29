import { cell, clip, cut, stamp, title, type Tone } from "./models.ts";
import type { BaseList, Opened, RecordList, RecordView, TableList } from "./session.ts";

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
  readonly table: boolean;
}
export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly warn: string | undefined;
}
export interface View {
  readonly notice: string;
  readonly opened: Opened | undefined;
  /** What the person has typed in the field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  readonly config: { panelRows: number; columns: number; fields: number; textChars: number };
}

export const IDLE =
  "Use /airtable to see your Airtable bases; /airtable appXXXXXXXXXXXXXX lists a base's tables, add a table id for its records and a record id for one record.";
/** The most bytes a field takes; what is sent is capped by the writes. */
export const COMPOSE_BYTES = 8000;
const SEARCH_BYTES = 400;
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const ID_BYTES = 240;
const CELL = 80;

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
const input = (
  nodeId: string,
  label: string,
  value: string,
  bytes: number,
  rows?: number,
): Node => ({
  kind: "input",
  nodeId,
  label,
  value,
  maxBytes: bytes,
  ...(rows === undefined ? {} : { multiline: true as const, rows }),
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
  return Buffer.byteLength(nodeId) <= ID_BYTES ? [button(nodeId, "Open", "open")] : [];
};
const named = (found: { name: string; id: string }) => found.name || found.id;
const back = () => button("back", "Back", "undo");
const PERMISSION: Readonly<Record<string, Tone>> = {
  create: "success",
  edit: "success",
  comment: "info",
  read: "neutral",
};

/** Prev and Next, when the list has more than one page. */
function pages(view: BaseList | RecordList): Node[] {
  const buttons = [
    ...(view.trail.length > 0 ? [button("prev", "‹ Prev")] : []),
    ...(view.next === "" ? [] : [button("next", "Next ›")]),
  ];
  return buttons.length === 0 ? [] : [group("pages", `Page ${view.trail.length + 1}`, buttons)];
}
const cutNote = (view: { truncated: boolean }): Node[] =>
  view.truncated
    ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
    : [];
const more = (total: number, shown: number): Node[] =>
  total > shown ? [text("more", `… ${total - shown} more not shown`)] : [];

function baseList(view: BaseList, rows: number, v: View): Node[] {
  const body =
    view.bases.length === 0
      ? [text("empty", "No bases: the token reaches none (add them to the token's access).")]
      : view.bases.slice(0, rows).map((found, at) =>
          group(`row-${at}`, "", [
            button(`open:${at}`, named(found), "database"),
            ...badges(
              `row-${at}-tags`,
              found.permission
                ? [
                    {
                      label: clip(found.permission, 40),
                      tone: PERMISSION[found.permission] ?? "neutral",
                    },
                  ]
                : [],
              v.drawn,
            ),
          ]),
        );
  return [...body, ...more(view.bases.length, rows), ...cutNote(view), ...pages(view)];
}

function tableList(view: TableList, rows: number): Node[] {
  const body =
    view.tables.length === 0
      ? [text("empty", "This base has no tables the token can see.")]
      : view.tables
          .slice(0, rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${at}`, named(found), "tab"),
              text(
                `row-${at}-meta`,
                `${found.fields.length} fields${found.primary ? ` · ${found.primary}` : ""}`,
              ),
            ]),
          );
  return [
    back(),
    text("crumb", named(view.base)),
    ...body,
    ...more(view.tables.length, rows),
    ...cutNote(view),
  ];
}

/** The records as a table (cards on a narrow screen), or its lines for a client that draws none. */
function grid(view: RecordList, rows: number, columns: number, drawn: Drawn): Node {
  const names = view.fields.slice(0, columns);
  const body = view.records
    .slice(0, rows)
    .map((found) => names.map((name) => clip(cell(found.fields[name]), CELL)));
  if (!drawn.table)
    return text("table", body.map((line, at) => `${at + 1}. ${line.join(" · ")}`).join("\n"));
  return {
    kind: "table",
    nodeId: "table",
    columns: names.map((name) => ({ label: clip(name, 60) || "Field", align: "left" as const })),
    rows: body,
  };
}

function recordList(view: RecordList, rows: number, v: View, columns: number): Node[] {
  const shown = Math.min(view.records.length, rows);
  const body: Node[] =
    view.records.length === 0
      ? [text("empty", view.search ? "No record matches." : "This table has no records.")]
      : [
          grid(view, rows, columns, v.drawn),
          group(
            "open",
            "Open",
            view.records
              .slice(0, rows)
              .map((found, at) =>
                button(`open:${at}`, `${at + 1}. ${title(found, view.table.primary)}`),
              ),
          ),
        ];
  return [
    back(),
    text("crumb", `${named(view.base)} › ${named(view.table)}`),
    ...(view.search
      ? [
          text("searching", `Search: “${clip(view.search, 80)}”`),
          button("clear", "Clear search", "close"),
        ]
      : []),
    ...body,
    ...more(view.records.length, shown),
    ...cutNote(view),
    ...pages(view),
    // The rows lead: the panel is short, and the fields below are a scroll away.
    input("search", "Search", view.search, SEARCH_BYTES),
    input("compose", "New record (Field: value)", v.compose, COMPOSE_BYTES, 3),
  ];
}

const BRIEF = 100;
/**
 * An opened record's fields: the short ones as a two-column table (cards on a narrow screen), or lines for a client
 * that draws none; long or multi-line values each under their field's name so their line breaks stay.
 */
function fieldNodes(
  shown: readonly (readonly [string, string])[],
  drawn: Drawn,
  chars: number,
): Node[] {
  const brief = shown.filter(([, value]) => value.length <= BRIEF && !value.includes("\n"));
  const long = shown.filter((one) => !brief.includes(one));
  const table: Node[] =
    brief.length === 0
      ? []
      : [
          drawn.table
            ? {
                kind: "table",
                nodeId: "fields",
                columns: [
                  { label: "Field", align: "left" },
                  { label: "Value", align: "left" },
                ],
                rows: brief.map(([name, value]) => [clip(name, 60) || "Field", value]),
              }
            : text("fields", brief.map(([name, value]) => `${name}: ${value}`).join("\n")),
        ];
  return [
    ...table,
    ...long.map(([name, value], at) =>
      group(`f-${at}`, name, [text(`f-${at}-v`, cut(value, chars))]),
    ),
  ];
}

/** An opened record: every field it has, in the table's order. */
function recordNode(view: RecordView, v: View, fields: number, chars: number): Node {
  const { record, table } = view;
  const order = new Map(table.fields.map((one, at) => [one.name, at]));
  const shown = Object.entries(record.fields)
    .map(([name, value]) => [name, cell(value)] as const)
    .filter(([, value]) => value !== "")
    .toSorted((a, b) => (order.get(a[0]) ?? 1e6) - (order.get(b[0]) ?? 1e6));
  const url = `https://airtable.com/${view.base.id}/${table.id}/${record.id}`;
  return group("opened", title(record, table.primary), [
    // Navigation and the changes lead: below a long record they would be a long scroll away.
    back(),
    ...browse(url),
    button("delete", "Delete", "trash"),
    text(
      "opened-facts",
      [named(table), stamp(record.created) && `created ${stamp(record.created)}`, record.id]
        .filter(Boolean)
        .join("  ·  "),
    ),
    ...fieldNodes(shown.slice(0, fields), v.drawn, chars),
    ...(shown.length > fields
      ? [text("fields-more", `… ${shown.length - fields} more fields not shown`)]
      : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some fields are missing.")]
      : []),
    input("compose", "Change fields (Field: value)", v.compose, COMPOSE_BYTES, 3),
  ]);
}

function build(view: View, rows: number, fields: number, chars: number): Node[] {
  const nodes: Node[] = [];
  const { opened } = view;
  if (view.notice !== "") nodes.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact body Airtable will receive, not a summary.
        text(`write-${entry.id}-preview`, entry.preview),
        ...(entry.warn ? [text(`write-${entry.id}-warn`, entry.warn)] : []),
        button(`approve-${entry.id}`, "Approve", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const { columns } = view.config;
  if (opened?.kind === "record") nodes.push(recordNode(opened, view, fields, chars));
  else if (opened?.kind === "records") nodes.push(...recordList(opened, rows, view, columns));
  else if (opened?.kind === "tables") nodes.push(...tableList(opened, rows));
  else if (opened?.kind === "bases")
    nodes.push(group("bases", "Bases", baseList(opened, rows, view)));
  else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
  nodes.push(button("refresh", "Refresh", "refresh"));
  return nodes;
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  let { panelRows: rows, fields, textChars: chars } = view.config;
  for (;;) {
    const children = build(view, rows, fields, chars);
    const nodes = children.reduce((sum, node) => sum + count(node), 0);
    if (
      (nodes <= MAX_NODES && Buffer.byteLength(JSON.stringify(children)) <= MAX_BYTES) ||
      (rows <= 1 && fields <= 1 && chars <= 100)
    )
      return children;
    rows = Math.max(1, rows >> 1);
    fields = Math.max(1, fields >> 1);
    chars = Math.max(100, chars >> 1);
  }
}
