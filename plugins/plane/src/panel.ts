import type { Link } from "./links.ts";
import { clip } from "./tools.ts";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface Row {
  readonly identifier: string;
  readonly title: string;
  readonly priority: string;
}
export interface Section {
  readonly label: string;
  /** Items in this state, of which `rows` lists the first few. */
  readonly total: number;
  readonly rows: readonly Row[];
}
/** An item the person opened: its fields, description, newest comments and the states it can move to. */
export interface Opened {
  readonly identifier: string;
  readonly title: string;
  readonly state: string;
  readonly facts: readonly string[];
  readonly description: string;
  readonly comments: readonly string[];
  readonly moves: readonly string[];
}
export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
}
export interface View {
  readonly workspace: string;
  readonly notice: string;
  readonly link: Link | undefined;
  readonly opened: Opened | undefined;
  /** My open items by state; undefined until loaded. */
  readonly sections: readonly Section[] | undefined;
  readonly waiting: readonly Waiting[];
}

export const IDLE =
  "Use /plane to see your open Plane work items; /plane link PROJ-12 links one to this session.";
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clip(label, 200),
  children,
});

function openedNode(opened: Opened): Node {
  return group("opened", `${opened.identifier}  ${clip(opened.title, 120)}`, [
    text("opened-facts", opened.facts.join("  ·  ")),
    ...(opened.description ? [text("opened-description", opened.description)] : []),
    ...opened.comments.map((comment, at) => text(`opened-comment-${at}`, comment)),
    ...opened.moves.map((name, at) => button(`move:${opened.identifier}:${at}`, `→ ${name}`)),
    button("close", "Close"),
  ]);
}

/** The most nodes one published view may hold (the host allows 128, each of its groups 32 children). */
const BUDGET = 120;
const GROUP_CHILDREN = 32;
const count = (node: Node): number =>
  1 + (node.kind === "group" ? node.children.reduce((sum, child) => sum + count(child), 0) : 0);

const kindsOf = (node: Node): Node["kind"][] => [
  node.kind,
  ...(node.kind === "group" ? node.children.flatMap(kindsOf) : []),
];
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export const interactionsOf = (children: readonly Node[]): ("group" | "text" | "button")[] => {
  const used = new Set(children.flatMap(kindsOf)).add("group");
  return (["group", "text", "button"] as const).filter((kind) => used.has(kind));
};

export function panelChildren(view: View): Node[] {
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clip(view.notice, 600)));
  if (view.link)
    head.push(
      group("linked", "Linked to this session", [
        text(
          "linked-text",
          `${view.link.identifier}  ${clip(view.link.title, 120)}  ·  ${view.link.state || "?"}`,
        ),
        button("linked-open", "Open"),
        button("unlink", "Unlink"),
      ]),
    );
  if (view.opened) head.push(openedNode(view.opened));
  for (const entry of view.waiting.slice(0, 8))
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        text(`write-${entry.id}-preview`, clip(entry.preview, 1500)),
        button(`approve-${entry.id}`, "Post"),
        button(`discard-${entry.id}`, "Discard"),
      ]),
    );
  const tail: Node[] = [button("refresh", "Refresh")];
  let room = BUDGET - [...head, ...tail].reduce((sum, node) => sum + count(node), 0);
  const body: Node[] = [];
  if (view.sections === undefined) {
    if (!view.opened && !view.link && view.waiting.length === 0) body.push(text("empty", IDLE));
  } else if (view.sections.length === 0)
    body.push(text("empty", "No open work items assigned to you."));
  else {
    let hidden = 0;
    view.sections.forEach((section, at) => {
      // One state: its group, then an Open button (titled with the item) and a Link button per item.
      const fit = Math.min(
        section.rows.length,
        Math.floor((room - 3) / 2),
        (GROUP_CHILDREN - 1) / 2,
      );
      if (body.length >= GROUP_CHILDREN - 6 || fit < 1) {
        hidden += section.total;
        return;
      }
      const rows = section.rows.slice(0, fit);
      room -= 1 + rows.length * 2;
      hidden += section.total - rows.length;
      body.push(
        group(
          `state-${at}`,
          `${section.label} (${section.total})`,
          rows.flatMap((row) => [
            button(
              `open:${row.identifier}`,
              `${row.identifier}  ${clip(row.title, 100)}${row.priority === "none" ? "" : `  ·  ${row.priority}`}`,
            ),
            button(`link:${row.identifier}`, "Link"),
          ]),
        ),
      );
    });
    if (hidden > 0) body.push(text("more", `… ${hidden} more not shown`));
  }
  return [...head, ...body, ...tail].slice(0, GROUP_CHILDREN);
}
