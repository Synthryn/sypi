import {
  ago,
  clip,
  cut,
  priorityTone,
  stamp,
  statusTone,
  urgencyTone,
  type Incident,
  type Tone,
} from "./models.ts";
import type { IncidentView, ListView, OnCallView, Opened, Tab } from "./session.ts";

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
  /** What the person has typed in the note field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly drawn: Drawn;
  /** The clock for ages, in ms since the epoch. */
  readonly now: number;
  readonly config: { panelRows: number; entries: number; notes: number; textChars: number };
}

export const IDLE =
  "Use /incidents to see open PagerDuty incidents; /incidents oncall shows who is on call, /incidents resolved the closed ones.";
/** The most bytes the note field takes; the text sent is capped by MAX_NOTE. */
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
/** "11-21 09:00": a timeline stamp without the year. */
const short = (iso: string) => stamp(iso).slice(5);

const TABS: readonly [Tab, string][] = [
  ["open", "Open"],
  ["triggered", "Triggered"],
  ["resolved", "Resolved"],
  ["oncall", "On call"],
];
const tabOf = (opened: Opened | undefined): Tab | undefined =>
  opened?.kind === "oncall"
    ? "oncall"
    : opened?.kind === "list" && opened.filter !== "acknowledged"
      ? opened.filter
      : undefined;

/** The tags of an incident, loudest first: status, urgency, priority. */
function tags(found: Incident): { label: string; tone: Tone }[] {
  return [
    { label: found.status || "?", tone: statusTone(found.status) },
    ...(found.urgency ? [{ label: found.urgency, tone: urgencyTone(found.urgency) }] : []),
    ...(found.priority ? [{ label: found.priority, tone: priorityTone(found.priority) }] : []),
  ];
}

function listNode(view: ListView, rows: number, drawn: Drawn, now: number): Node[] {
  const body: Node[] =
    view.incidents.length === 0
      ? [text("empty", `No ${view.filter} incidents.`)]
      : view.incidents
          .slice(0, rows)
          .map((found, at) =>
            group(`row-${at}`, "", [
              button(`open:${at}`, `#${found.number} ${found.title}`),
              badges(`row-${at}-tags`, tags(found), drawn),
              text(
                `row-${at}-meta`,
                [found.service, ago(found.created, now), found.assignees.join(", ") || "unassigned"]
                  .filter(Boolean)
                  .join(" · "),
              ),
            ]),
          );
  const hidden =
    view.incidents.length - Math.min(view.incidents.length, rows) + (view.more ? 1 : 0);
  return [
    ...body,
    ...(hidden > 0 ? [text("more", `… ${hidden}${view.more ? "+" : ""} more not shown`)] : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some rows are missing.")]
      : []),
  ];
}

function onCallNode(view: OnCallView, rows: number): Node[] {
  const shown = view.shifts.slice(0, rows);
  return [
    ...(shown.length === 0 ? [text("empty", "Nobody is on call.")] : []),
    ...shown.map((shift, at) =>
      group(`shift-${at}`, shift.who, [
        text(
          `shift-${at}-meta`,
          [
            shift.policy,
            shift.level > 0 && `level ${shift.level}`,
            shift.schedule,
            shift.until && `until ${short(shift.until)}`,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      ]),
    ),
    ...(view.shifts.length > shown.length || view.more ? [text("more", "… more not shown")] : []),
    ...(view.truncated
      ? [text("cut", "The host cut the answer at its size cap; some shifts are missing.")]
      : []),
  ];
}

function incidentNode(view: IncidentView, v: View, entries: number, notes: number, chars: number) {
  const { incident: found } = view;
  const lines = view.entries.slice(-entries).map((e) => `${short(e.when)} ${e.summary}`);
  return group("opened", `#${found.number} ${found.title}`, [
    // Navigation and the changes lead: below the timeline they would be a long scroll away.
    button("back", "Back"),
    ...browse(found.url),
    ...(found.status === "triggered" ? [button("acknowledge", "Acknowledge")] : []),
    ...(found.status === "resolved" ? [] : [button("resolve", "Resolve")]),
    badges("opened-badges", tags(found), v.drawn),
    text(
      "opened-facts",
      clip(
        [
          found.service,
          found.assignees.join(", ") || "unassigned",
          found.policy,
          `${stamp(found.created)} (${ago(found.created, v.now)} ago)`,
        ]
          .filter(Boolean)
          .join("  ·  "),
        400,
      ),
    ),
    ...(lines.length > 0
      ? [
          text(
            "timeline",
            [...lines, ...(view.moreEntries ? ["… earlier entries not shown"] : [])].join("\n"),
          ),
        ]
      : []),
    ...view.notes
      .slice(-notes)
      .map((entry, at) =>
        group(`note-${at}`, `${entry.author} · ${short(entry.when)}`, [
          text(`note-${at}-text`, cut(entry.body, chars)),
        ]),
      ),
    ...(view.moreNotes ? [text("notes-more", "… earlier notes not shown")] : []),
    {
      kind: "input",
      nodeId: "compose",
      label: "Note",
      value: v.compose,
      maxBytes: COMPOSE_BYTES,
      multiline: true,
      rows: 3,
    },
  ]);
}

function build(view: View, rows: number, entries: number, notes: number, chars: number): Node[] {
  const nodes: Node[] = [];
  if (view.notice !== "") nodes.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 3))
    nodes.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact text PagerDuty will receive, not a summary.
        text(`write-${entry.id}-preview`, entry.preview),
        button(`approve-${entry.id}`, "Approve", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const { opened } = view;
  if (opened?.kind === "incident") nodes.push(incidentNode(opened, view, entries, notes, chars));
  else {
    const active = tabOf(opened);
    nodes.push(
      group(
        "tabs",
        "PagerDuty",
        TABS.map(([tab, label]) => button(`tab:${tab}`, tab === active ? `● ${label}` : label)),
      ),
    );
    if (opened?.kind === "list") nodes.push(...listNode(opened, rows, view.drawn, view.now));
    else if (opened?.kind === "oncall") nodes.push(...onCallNode(opened, rows));
    else if (view.waiting.length === 0) nodes.push(text("empty", IDLE));
  }
  nodes.push(button("refresh", "Refresh", "refresh"));
  return nodes;
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  let { panelRows: rows, entries, notes, textChars: chars } = view.config;
  for (;;) {
    const children = build(view, rows, entries, notes, chars);
    const nodes = children.reduce((sum, node) => sum + count(node), 0);
    if (
      (nodes <= MAX_NODES && Buffer.byteLength(JSON.stringify(children)) <= MAX_BYTES) ||
      (rows <= 1 && entries <= 1 && notes <= 1 && chars <= 100)
    )
      return children;
    rows = Math.max(1, rows >> 1);
    entries = Math.max(1, entries >> 1);
    notes = Math.max(1, notes >> 1);
    chars = Math.max(100, chars >> 1);
  }
}
