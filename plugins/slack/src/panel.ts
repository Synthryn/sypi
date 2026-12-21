import type { Configuration } from "./config.ts";
import type { Channel } from "./models.ts";
import type { Draft, Line, Opened } from "./session.ts";
import { label } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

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
  | { kind: "group"; nodeId: string; label: string; children: Node[] };

export interface Waiting {
  readonly id: string;
  readonly action: string;
  readonly target: string;
  readonly text: string;
}
export interface View {
  readonly notice: string;
  readonly channels: readonly Channel[] | undefined;
  readonly opened: Opened | undefined;
  readonly draft: Draft | undefined;
  /** What the person has typed in the message field. */
  readonly compose: string;
  readonly waiting: readonly Waiting[];
  readonly config: Pick<
    Configuration,
    "panelChannels" | "panelMessages" | "messageChars" | "destinations"
  >;
}

/** What the panel says until Slack is connected: one action, not the setup steps (the command reports those). */
export const CONNECT_WHY =
  "Read channels, search messages and post with your approval. Connect with your Slack token.";
export const IDLE =
  "Use /slack to see your Slack channels; /slack #channel reads one, /slack search words finds messages, /slack post #channel text sends one after you approve it.";
export const INTERACTIONS = ["group", "text", "button", "input"] as const;
/** The most bytes the message field takes; the text sent is capped by MAX_TEXT. */
export const COMPOSE_BYTES = 3000;
/** What one published view may hold: the host takes 128 nodes and a view of 16 KiB. */
const MAX_NODES = 120;
const MAX_BYTES = 14_000;
const SHARE_CHOICES = 8;

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, name: string, icon?: string): Node => ({
  kind: "button",
  nodeId,
  label: name,
  ...(icon === undefined ? {} : { icon }),
});
const group = (nodeId: string, name: string, children: Node[]): Node => ({
  kind: "group",
  nodeId,
  label: clipLine(name, 200),
  children,
});
const count = (node: Node): number =>
  1 + (node.kind === "group" ? node.children.reduce((sum, child) => sum + count(child), 0) : 0);
const kindsOf = (node: Node): Node["kind"][] => [
  node.kind,
  ...(node.kind === "group" ? node.children.flatMap(kindsOf) : []),
];
/** The interactions a published tree uses: the host requires the declaration to match them exactly. */
export const interactionsOf = (children: readonly Node[]): (typeof INTERACTIONS)[number][] => {
  const used = new Set(children.flatMap(kindsOf)).add("group");
  return INTERACTIONS.filter((kind) => used.has(kind));
};

function lineNode(opened: Opened, line: Line, at: number, chars: number): Node {
  const parts: Node[] = [text(`m${at}-text`, clipLine(line.body, chars))];
  // A thread has one reply button for all of it; a message elsewhere starts or joins its own thread.
  if (line.channelId !== "" && opened.kind !== "thread")
    parts.push(
      button(
        `client:insert:/slack reply ${line.channelId} ${line.thread} `,
        line.replies > 0 ? "Reply in thread" : "Reply",
      ),
    );
  if (opened.kind === "channel" && line.replies > 0)
    parts.push(
      button(`thread:${at}`, `Read ${line.replies} ${line.replies === 1 ? "reply" : "replies"}`),
    );
  return group(
    `m${at}`,
    `${line.when} · ${line.who}${opened.kind === "search" && line.channelName ? ` · ${line.channelName}` : ""}`,
    parts,
  );
}

function openedNode(opened: Opened, shown: number, chars: number, compose: string): Node {
  // A channel's newest messages are its last; a thread reads from its start; search hits lead with the newest.
  const start = opened.kind === "channel" ? Math.max(0, opened.lines.length - shown) : 0;
  const kept = opened.lines.slice(start, start + shown);
  const hidden = opened.lines.length - kept.length + (opened.more ? 1 : 0);
  return group("opened", opened.title, [
    // Actions lead, Reload first (the client draws the first button as primary) and the ways out last.
    button("reload", "Reload"),
    ...(opened.kind === "thread" && opened.channelId ? [button("back", "Back to channel")] : []),
    button("close", "Close"),
    ...(kept.length === 0 ? [text("opened-empty", "Nothing to show.")] : []),
    ...kept.map((line, at) => lineNode(opened, line, start + at, chars)),
    ...(hidden > 0
      ? [text("opened-more", `… ${hidden}${opened.more ? "+" : ""} more not shown`)]
      : []),
    ...(opened.kind === "thread" && opened.channelId
      ? [button(`client:insert:/slack reply ${opened.channelId} ${opened.thread} `, "Reply")]
      : []),
    ...(opened.channelId === ""
      ? []
      : [
          {
            kind: "input" as const,
            nodeId: "compose",
            label: opened.kind === "thread" ? "Reply in thread" : "Message",
            value: compose,
            maxBytes: COMPOSE_BYTES,
            multiline: true as const,
            rows: 3,
          },
        ]),
  ]);
}

function build(view: View, channels: number, messages: number): Node[] {
  if (view.config.destinations.length === 0)
    return [
      group("connect", "Connect Slack", [
        text("connect-why", CONNECT_WHY),
        button("client:connect:api https://slack.com/api slack", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clipLine(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 4))
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact text Slack will receive, not a summary.
        text(`write-${entry.id}-text`, entry.text),
        button(`approve-${entry.id}`, "Post", "success"),
        button(`discard-${entry.id}`, "Discard", "close"),
      ]),
    );
  const picks = (view.channels ?? []).slice(0, SHARE_CHOICES);
  if (view.draft)
    head.push(
      group("draft", view.draft.code ? "Share this code to…" : "Share this to…", [
        text("draft-text", clipLine(view.draft.text, 300)),
        ...(picks.length === 0
          ? [text("draft-none", "No channels to pick; use /slack share #channel text.")]
          : []),
        ...picks.map((entry) => button(`share:${entry.id}`, label(entry))),
        button("draft-clear", "Cancel"),
      ]),
    );
  if (view.opened)
    head.push(openedNode(view.opened, messages, view.config.messageChars, view.compose));
  const tail: Node[] = [button("refresh", "Refresh")];
  const body: Node[] = [];
  if (view.channels === undefined) {
    if (!view.opened && !view.draft && view.waiting.length === 0) body.push(text("empty", IDLE));
  } else if (view.channels.length === 0) body.push(text("empty", "You are in no channels."));
  else {
    const shown = view.channels.slice(0, channels);
    body.push(
      group(
        "channels",
        `Channels (${view.channels.length})`,
        shown.map((entry) =>
          button(
            `open:${entry.id}`,
            `${label(entry)}${entry.private ? " · private" : ""}${entry.members > 0 ? ` · ${entry.members}` : ""}`,
          ),
        ),
      ),
    );
    if (shown.length < view.channels.length)
      body.push(text("more", `… ${view.channels.length - shown.length} more not shown`));
  }
  return [...head, ...body, ...tail];
}

/** The panel's nodes, with the lists cut (halving) until the view fits what the host takes. */
export function panelChildren(view: View): Node[] {
  let channels = view.config.panelChannels;
  let messages = view.config.panelMessages;
  for (;;) {
    const children = build(view, channels, messages);
    const nodes = children.reduce((sum, node) => sum + count(node), 0);
    if (
      (nodes <= MAX_NODES && Buffer.byteLength(JSON.stringify(children)) <= MAX_BYTES) ||
      (channels <= 1 && messages <= 1)
    )
      return children;
    channels = Math.max(1, channels >> 1);
    messages = Math.max(1, messages >> 1);
  }
}
