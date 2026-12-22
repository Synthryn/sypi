import type { Configuration, Tone } from "./config.ts";
import { toneOf, type Link } from "./links.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

export type Node =
  | { kind: "text"; nodeId: string; text: string }
  | { kind: "button"; nodeId: string; label: string; icon?: string }
  | { kind: "badges"; nodeId: string; items: { label: string; tone: Tone }[] }
  | { kind: "diff"; nodeId: string; label: string; text: string }
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface Row {
  readonly identifier: string;
  readonly title: string;
  readonly priority: string;
}
export interface Section {
  readonly label: string;
  /** Issues in this state, of which `rows` lists the first few. */
  readonly total: number;
  readonly rows: readonly Row[];
}
export interface Opened {
  readonly identifier: string;
  readonly title: string;
  readonly url: string;
  readonly state: string;
  readonly stateType: string;
  readonly priority: string;
  readonly facts: readonly string[];
  readonly description: string;
  readonly comments: readonly string[];
  readonly moves: readonly string[];
}
interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  readonly diff: string | undefined;
}
export interface View {
  readonly notice: string;
  readonly link: Link | undefined;
  readonly opened: Opened | undefined;
  /** My open issues by state; undefined until loaded. */
  readonly sections: readonly Section[] | undefined;
  readonly waiting: readonly Waiting[];
  readonly config: Pick<Configuration, "tones" | "stateTones" | "clientButtons" | "destinations">;
}

/** What the panel says until Linear is connected: one action, not the setup steps (the command reports those). */
const CONNECT_WHY =
  "See your open issues, link one to a session and change issues with your approval. Connect with your Linear API key.";
export const IDLE =
  "Use /linear to see your open Linear issues; /linear link ENG-12 links one to this session.";
/** Card text shown together, as encoded: a plugin frame is 64 KiB and the rest of the panel needs room. */
export const CARD_BYTES = 40_000;
export const cardBytes = (preview: string, diff?: string) =>
  Buffer.byteLength(JSON.stringify([preview, diff]));
export const TOO_LONG = "Nothing was sent: the change is too long to show, split it.";
const ID_BYTES = 240;
const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string, icon?: string): Node => ({
  kind: "button",
  nodeId,
  label,
  ...(icon === undefined ? {} : { icon }),
});
const group = (nodeId: string, label: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clipLine(label, 200),
  children,
});

function clientButtons(view: View, identifier: string, url: string): Node[] {
  const make = (verb: "insert" | "copy", value: string, label: string): Node[] => {
    const nodeId = `client:${verb}:${value}`;
    return value !== "" && Buffer.byteLength(nodeId) <= ID_BYTES ? [button(nodeId, label)] : [];
  };
  return [
    ...(view.config.clientButtons.includes("insert")
      ? make("insert", identifier, "Insert in message")
      : []),
    ...(view.config.clientButtons.includes("copy") ? make("copy", url, "Copy link") : []),
  ];
}

function openedNode(opened: Opened, view: View): Node {
  return group("opened", `${opened.identifier}  ${clipLine(opened.title, 120)}`, [
    {
      kind: "badges",
      nodeId: "opened-badges",
      items: [
        { label: opened.state || "no state", tone: toneOf(view.config, opened.stateType) },
        ...(opened.priority === "none"
          ? []
          : [{ label: opened.priority, tone: "neutral" as const }]),
      ],
    },
    text("opened-facts", opened.facts.join("  ·  ")),
    ...(opened.description ? [text("opened-description", opened.description)] : []),
    ...opened.comments.map((comment, at) => text(`opened-comment-${at}`, comment)),
    ...opened.moves.map((name, at) => button(`move:${opened.identifier}:${at}`, `Move to ${name}`)),
    ...clientButtons(view, opened.identifier, opened.url),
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
export const INTERACTIONS = ["group", "text", "button", "badges", "diff"] as const;
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export const interactionsOf = (children: readonly Node[]): (typeof INTERACTIONS)[number][] => {
  const used = new Set(children.flatMap(kindsOf)).add("group");
  return INTERACTIONS.filter((kind) => used.has(kind));
};

export function panelChildren(view: View): Node[] {
  if (view.config.destinations.length === 0)
    return [
      group("connect", "Connect Linear", [
        text("connect-why", CONNECT_WHY),
        button("client:connect:api https://api.linear.app linear", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clipLine(view.notice, 600)));
  if (view.link)
    head.push(
      group("linked", "Linked to this session", [
        {
          kind: "badges",
          nodeId: "linked-badge",
          items: [
            { label: view.link.state || "?", tone: toneOf(view.config, view.link.stateType) },
          ],
        },
        text("linked-text", `${view.link.identifier}  ${clipLine(view.link.title, 120)}`),
        button("linked-open", "Open"),
        ...(view.opened?.identifier === view.link.identifier
          ? []
          : clientButtons(view, view.link.identifier, view.link.url)),
        button("unlink", "Unlink"),
      ]),
    );
  if (view.opened) head.push(openedNode(view.opened, view));
  let shown = 0;
  let used = 0;
  for (const entry of view.waiting.slice(0, 8)) {
    used += cardBytes(entry.preview, entry.diff);
    if (used > CARD_BYTES) break;
    shown++;
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        text(`write-${entry.id}-preview`, entry.preview),
        ...(entry.diff
          ? [
              {
                kind: "diff" as const,
                nodeId: `write-${entry.id}-diff`,
                label: "Description",
                text: entry.diff,
              },
            ]
          : []),
        button(`approve-${entry.id}`, "Post"),
        button(`discard-${entry.id}`, "Discard"),
      ]),
    );
  }
  if (view.waiting.length > shown)
    head.push(
      text("more-waiting", `${view.waiting.length - shown} more changes wait for an answer.`),
    );
  const tail: Node[] = [button("refresh", "Refresh")];
  let room = BUDGET - [...head, ...tail].reduce((sum, node) => sum + count(node), 0);
  const body: Node[] = [];
  if (view.sections === undefined) {
    if (!view.opened && !view.link && view.waiting.length === 0) body.push(text("empty", IDLE));
  } else if (view.sections.length === 0)
    body.push(text("empty", "No open Linear issues assigned to you."));
  else {
    let hidden = 0;
    view.sections.forEach((section, at) => {
      // One state: its group, then an Open button (titled with the issue) and a Link button per issue.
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
              `${row.identifier}  ${clipLine(row.title, 100)}${row.priority === "none" ? "" : `  ·  ${row.priority}`}`,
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
