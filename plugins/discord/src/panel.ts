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

/** What the panel says until Discord is connected: one action, not the setup steps (the command reports those). */
export const CONNECT_WHY =
  "Read channels and post with your approval. Connect with your Discord bot token.";
export const IDLE =
  "Use /discord to see the channels your bot can read; /discord #channel reads one, /discord post #channel text sends a message after you approve it.";
export const INTERACTIONS = ["group", "text", "button", "input"] as const;
/** The most bytes the message field takes; the text sent is capped by MAX_TEXT. */
export const COMPOSE_BYTES = 2400;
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
  // A thread's messages are answered in the field below; a channel's one by one.
  if (opened.kind === "channel") {
    parts.push(
      button(`client:insert:/discord reply ${line.channelId} ${line.id} `, "Reply", "quote"),
    );
    if (line.thread !== "")
      parts.push(
        button(
          `thread:${at}`,
          `${line.threadName ? `${clipLine(line.threadName, 40)} · ` : ""}${line.replies} ${line.replies === 1 ? "message" : "messages"}`,
        ),
      );
  }
  return group(`m${at}`, `${line.when} · ${line.who}`, parts);
}

function openedNode(opened: Opened, shown: number, chars: number, compose: string): Node {
  // The newest messages are the last; keep those.
  const start = Math.max(0, opened.lines.length - shown);
  const kept = opened.lines.slice(start);
  const hidden = start + (opened.more ? 1 : 0);
  return group("opened", opened.title, [
    // Navigation leads: below eight messages and the message field it would be a long scroll away.
    ...(opened.kind === "thread" && opened.parentId ? [button("back", "Back", "undo")] : []),
    button("close", "Close", "close"),
    button("reload", "Reload", "refresh"),
    ...(kept.length === 0 ? [text("opened-empty", "Nothing to show.")] : []),
    ...kept.map((line, at) => lineNode(opened, line, start + at, chars)),
    ...(hidden > 0
      ? [text("opened-more", `… ${hidden}${opened.more ? "+" : ""} older not shown`)]
      : []),
    {
      kind: "input" as const,
      nodeId: "compose",
      label: opened.kind === "thread" ? "Message in thread" : "Message",
      value: compose,
      maxBytes: COMPOSE_BYTES,
      multiline: true as const,
      rows: 3,
    },
  ]);
}

function build(view: View, channels: number, messages: number): Node[] {
  if (view.config.destinations.length === 0)
    return [
      group("connect", "Connect Discord", [
        text("connect-why", CONNECT_WHY),
        button("client:connect:api https://discord.com/api/v10 discord", "Connect", "plug"),
        button("refresh", "Refresh"),
      ]),
    ];
  const head: Node[] = [];
  if (view.notice !== "") head.push(text("notice", clipLine(view.notice, 600)));
  for (const entry of view.waiting.slice(0, 4))
    head.push(
      group(`write-${entry.id}`, `Approve: ${entry.action}`, [
        text(`write-${entry.id}-target`, entry.target),
        // The exact text Discord will receive, not a summary.
        text(`write-${entry.id}-text`, entry.text),
        button(`approve-${entry.id}`, "Post", "success"),
        button(`discard-${entry.id}`, "Discard"),
      ]),
    );
  const everyone = view.channels ?? [];
  const servers = new Set(everyone.map((entry) => entry.guildId)).size;
  const named = (entry: Channel) =>
    `${entry.thread ? `↳ ${entry.name}` : label(entry)}${servers > 1 && entry.guildName ? ` · ${entry.guildName}` : ""}`;
  if (view.draft)
    head.push(
      group("draft", view.draft.code ? "Share this code to…" : "Share this to…", [
        text("draft-text", clipLine(view.draft.text, 300)),
        ...(everyone.length === 0
          ? [text("draft-none", "No channels to pick; use /discord share #channel text.")]
          : []),
        ...everyone
          .filter((entry) => !entry.thread)
          .slice(0, SHARE_CHOICES)
          .map((entry) => button(`share:${entry.id}`, named(entry))),
        button("draft-clear", "Cancel"),
      ]),
    );
  if (view.opened)
    head.push(openedNode(view.opened, messages, view.config.messageChars, view.compose));
  const tail: Node[] = [button("refresh", "Refresh", "refresh")];
  const body: Node[] = [];
  if (view.channels === undefined) {
    if (!view.opened && !view.draft && view.waiting.length === 0) body.push(text("empty", IDLE));
  } else if (everyone.length === 0) body.push(text("empty", "The bot sees no channels."));
  else {
    const shown = everyone.slice(0, channels);
    body.push(
      group(
        "channels",
        `Channels (${everyone.length})`,
        shown.map((entry) => button(`open:${entry.id}`, named(entry))),
      ),
    );
    if (shown.length < everyone.length)
      body.push(text("more", `… ${everyone.length - shown.length} more not shown`));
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
