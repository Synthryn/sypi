import { STATUS_CODES } from "node:http";
import type { Configuration } from "./config.ts";
import {
  badgesNode,
  button,
  codeNode,
  group,
  tableNode,
  text,
  type Drawn,
  type Node,
  type Tone,
} from "./nodes.ts";
import { requestHead, type Reply, type Staged } from "./send.ts";
import { clip } from "@synthryn/sypi/sdk/host";

const MAX_HEADERS = 24;
const tone = (status: number): Tone =>
  status < 200
    ? "neutral"
    : status < 300
      ? "success"
      : status < 400
        ? "info"
        : status < 500
          ? "warning"
          : "danger";

/** The card that holds a request until the person presses Approve: the whole request, as it would go. */
export function approvalNodes(staged: Staged, spec: string, drawn: Drawn): Node {
  return group("approval", `Approve: ${staged.method} ${clip(staged.url, 100)}`, [
    text(
      "approve-target",
      `Through ${staged.destination.method} ${staged.destination.url} · from ${spec}`,
    ),
    codeNode("approve-request", "http", requestHead(staged), drawn),
    // The body is text so it wraps: a phone's width must not hide the end of what is sent.
    ...(staged.body === "" ? [] : [text("approve-body", staged.body)]),
    ...(staged.dropped.length > 0
      ? [
          text(
            "approve-dropped",
            `Not sent by hand (the host adds credentials): ${staged.dropped.join(", ")}`,
          ),
        ]
      : []),
    text("approve-note", "Nothing is sent until you press Approve."),
    button("approve", "Approve and send", "success"),
    button("discard", "Discard", "close"),
  ]);
}

/** What the server answered: status, timing, headers and the body, cut to what fits. */
export function replyNodes(reply: Reply, config: Configuration, drawn: Drawn, scale: number): Node {
  const phrase = STATUS_CODES[reply.status];
  const headers = Object.entries(reply.headers).slice(0, MAX_HEADERS);
  const type = reply.headers["content-type"] ?? "";
  const shown = clip(reply.body, Math.floor(config.responseChars / scale));
  return group("reply", `Response ${reply.status}`, [
    badgesNode(
      "reply-badges",
      [
        {
          label: `${reply.status}${phrase === undefined ? "" : ` ${phrase}`}`,
          tone: tone(reply.status),
        },
        { label: `${reply.ms} ms`, tone: "neutral" },
        { label: `${reply.bytes} B`, tone: "neutral" },
        ...(reply.cut ? [{ label: "cut", tone: "warning" as const }] : []),
      ],
      drawn,
    ),
    ...(headers.length > 0
      ? [tableNode("reply-headers", ["Header", "Value"], headers, drawn, Math.floor(120 / scale))]
      : []),
    ...(reply.withheld === "" ? [] : [text("reply-withheld", `Body withheld: ${reply.withheld}.`)]),
    ...(shown === ""
      ? [text("reply-empty", "No body.")]
      : [codeNode("reply-body", /json/iu.test(type) ? "json" : "text", shown, drawn)]),
    ...(reply.cut ? [text("reply-cut", "The body is longer than what is shown.")] : []),
  ]);
}
