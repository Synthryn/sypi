import type { Configuration, Tone } from "./config.ts";
import { badgesNode, codeNode, type Drawn, type Node } from "./nodes.ts";
import { clip } from "./tools.ts";

export interface Row {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly events: number;
}
/** The issues of one project, of which `rows` lists the first few. */
export interface Section {
  readonly project: string;
  readonly issues: number;
  readonly events: number;
  readonly rows: readonly Row[];
}
/** A frame the person can open in the editor. */
export interface OpenFrame {
  readonly path: string;
  readonly line: number;
}
/** An issue the person opened: its fields, where it fails and what they can do about it. */
export interface Opened {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly url: string;
  readonly level: string;
  readonly status: string;
  readonly facts: readonly string[];
  readonly badges: readonly string[];
  /** The raised exception. */
  readonly header: string;
  /** Where the code below came from, in words; empty when there is none. */
  readonly origin: string;
  readonly code: string;
  readonly language: string;
  /** The frame list, one line per frame. */
  readonly frames: readonly string[];
  readonly open: readonly OpenFrame[];
  /** The request to fix it that the ask button puts in the message. */
  readonly fix: string;
  readonly moves: readonly string[];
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
  /** Open issues by project; undefined until loaded. */
  readonly sections: readonly Section[] | undefined;
  readonly waiting: readonly Waiting[];
  readonly config: Pick<
    Configuration,
    "levelTones" | "statusTones" | "clientButtons" | "openButton"
  >;
  readonly drawn: Drawn;
}

export const IDLE =
  "Use /errors to see your unresolved errors by project; /errors PROJECT-1A opens one with its stack trace.";
const ID_BYTES = 240;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clip(label, 200),
  children,
});
const tone = (map: Readonly<Record<string, Tone>>, key: string): Tone => map[key] ?? "neutral";

/** A button whose id carries `value`; none when the value does not fit a node id. */
function intent(verb: "insert" | "copy", value: string, label: string): Node[] {
  const nodeId = `client:${verb}:${value}`;
  return value !== "" && Buffer.byteLength(nodeId) <= ID_BYTES ? [button(nodeId, label)] : [];
}

function openedNode(opened: Opened, view: View): Node {
  const { config, drawn } = view;
  const buttons = config.clientButtons;
  return group("opened", `${opened.shortId}  ${clip(opened.title, 120)}`, [
    badgesNode(
      "opened-badges",
      [
        ...(opened.level
          ? [{ label: opened.level, tone: tone(config.levelTones, opened.level) }]
          : []),
        ...(opened.status
          ? [{ label: opened.status, tone: tone(config.statusTones, opened.status) }]
          : []),
        ...opened.badges.map((label) => ({ label, tone: "neutral" as const })),
      ],
      drawn,
    ),
    text("opened-facts", opened.facts.join("  ·  ")),
    ...(opened.header ? [text("opened-header", clip(opened.header, 400))] : []),
    ...(opened.code
      ? [
          text("opened-origin", opened.origin),
          codeNode("opened-code", opened.language, opened.code, drawn),
        ]
      : []),
    ...(opened.frames.length > 0 ? [text("opened-frames", opened.frames.join("\n"))] : []),
    ...(config.openButton
      ? opened.open.map((frame, at) =>
          button(`frame:${at}`, `Open ${clip(`${frame.path}:${frame.line}`, 120)}`),
        )
      : []),
    ...(buttons.includes("insert") ? intent("insert", opened.fix, "Ask the agent to fix") : []),
    ...(buttons.includes("copy") ? intent("copy", opened.url, "Copy link") : []),
    ...opened.moves.map((name, at) => button(`move:${opened.id}:${at}`, `→ ${name}`)),
    button("close", "Close"),
  ]);
}

/** The most nodes one published view may hold (the host allows 128, each of its groups 32 children). */
const BUDGET = 120;
const GROUP_CHILDREN = 32;
const count = (node: Node): number =>
  1 + (node.kind === "group" ? node.children.reduce((sum, child) => sum + count(child), 0) : 0);

export function panelChildren(view: View): Node[] {
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clip(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 8))
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        text(`write-${entry.id}-preview`, clip(entry.preview, 1500)),
        button(`approve-${entry.id}`, "Post"),
        button(`discard-${entry.id}`, "Discard"),
      ]),
    );
  if (view.opened) head.push(openedNode(view.opened, view));
  const tail: Node[] = [button("refresh", "Refresh")];
  let room = BUDGET - [...head, ...tail].reduce((sum, node) => sum + count(node), 0);
  const body: Node[] = [];
  if (view.sections === undefined) {
    if (!view.opened && view.waiting.length === 0) body.push(text("empty", IDLE));
  } else if (view.sections.length === 0) body.push(text("empty", "No unresolved errors."));
  else {
    let hidden = 0;
    view.sections.forEach((section, at) => {
      // One project: its group and an Open button (titled with the issue) per issue.
      const fit = Math.min(section.rows.length, room - 2, GROUP_CHILDREN - 1);
      if (body.length >= GROUP_CHILDREN - 6 || fit < 1) {
        hidden += section.issues;
        return;
      }
      const rows = section.rows.slice(0, fit);
      room -= 1 + rows.length;
      hidden += section.issues - rows.length;
      body.push(
        group(
          `project-${at}`,
          `${section.project} (${section.issues} ${section.issues === 1 ? "issue" : "issues"} · ${section.events} events)`,
          rows.map((row) =>
            button(`open:${row.id}`, `${row.shortId}  ${clip(row.title, 100)}  ·  ${row.events}×`),
          ),
        ),
      );
    });
    if (hidden > 0) body.push(text("more", `… ${hidden} more not shown`));
  }
  return [...head, ...body, ...tail].slice(0, GROUP_CHILDREN);
}
