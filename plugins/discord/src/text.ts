/** Discord refuses a message over 2000 characters; a long answer is sent in a few pieces. */
const PIECE = 1900;
const MAX_PIECES = 4;

/** The host's channel notifications, as the package receives them. */
export interface Wake {
  readonly occurrenceId: string;
  readonly remainingMs: number;
}
export interface Reply extends Wake {
  readonly conversation: string;
  readonly text: string;
}
export interface Offer extends Wake {
  readonly conversation: string;
  readonly approvalId: string;
  readonly nonce: string;
  readonly summary: string;
  readonly expiresAt: number;
}
/** What the package tells the host over the channel; the instance and channel ids are filled in by the caller. */
export type ChannelCall =
  | { readonly method: "plugin.channel.connect"; readonly params: { readonly url: string } }
  | { readonly method: "plugin.channel.send"; readonly params: { readonly data: string } }
  | {
      readonly method: "plugin.channel.inbound";
      readonly params: {
        readonly sender: string;
        readonly conversation: string;
        readonly text: string;
      };
    }
  | {
      readonly method: "plugin.channel.answer";
      readonly params: {
        readonly sender: string;
        readonly conversation: string;
        readonly approvalId: string;
        readonly nonce: string;
        readonly decision: "approve" | "deny";
      };
    };
/** Sends a notification to the host. */
export type ToHost = (call: ChannelCall) => void;
/** `value` cut to at most `bytes` UTF-8 bytes on a code-point boundary; a lone surrogate becomes U+FFFD. */
export const cutBytes = (value: string, bytes: number): string => {
  let used = 0;
  let out = "";
  for (const unit of value) {
    const point = /[\ud800-\udfff]/u.test(unit) ? "\ufffd" : unit;
    used += Buffer.byteLength(point);
    if (used > bytes) break;
    out += point;
  }
  return out;
};

/** `body` in pieces Discord takes; what does not fit in the last piece is cut. */
export const pieces = (body: string): string[] => {
  const points = Array.from(body);
  const out: string[] = [];
  for (let at = 0; at < points.length && out.length < MAX_PIECES; at += PIECE)
    out.push(points.slice(at, at + PIECE).join(""));
  if (points.length > PIECE * MAX_PIECES) out[out.length - 1] += "…";
  return out;
};

/** A conversation is a channel id, plus `:<message id>` when the message was a mention (answered as a reply to it). */
export const conversationOf = (channel: string, reply?: string): string =>
  reply === undefined ? channel : `${channel}:${reply}`;
export const split = (conversation: string): { channel: string; reply: string | undefined } => {
  const at = conversation.indexOf(":");
  return at < 0
    ? { channel: conversation, reply: undefined }
    : { channel: conversation.slice(0, at), reply: conversation.slice(at + 1) };
};
