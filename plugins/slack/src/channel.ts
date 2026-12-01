import { Slack, SlackError } from "./api.ts";
import { SOCKET_METHOD, type Host } from "./host.ts";
import { list, record, text } from "./models.ts";

/** The channel id this package declares in its manifest. */
export const CHANNEL = "slack";
export const APPROVE = "sypi_approve";
export const DENY = "sypi_deny";
/** Longest message text, in UTF-8 bytes, the host's frame takes. */
const MAX_TEXT_BYTES = 8192;
/** Longest escaped summary shown whole in an approval; a longer one is answered on the screen. */
const MAX_SUMMARY = 2800;
const MAX_SEEN = 256;
/** What fits the host's 16 KiB form with the token and, for an approval, its blocks. */
const MAX_REPLY = 3000;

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
export type ToHost = (call: ChannelCall) => void;

/** Slack escapes `&`, `<` and `>` in message text; anything else is shown as typed. */
export const escape = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** `value` cut to at most `bytes` UTF-8 bytes on a code-point boundary; a lone surrogate becomes U+FFFD. */
export const cutBytes = (value: string, bytes: number): string => {
  let used = 0;
  let out = "";
  for (const unit of value) {
    // A lone surrogate is not text; it becomes U+FFFD, as a well-formed string would carry it.
    const point = /[\ud800-\udfff]/u.test(unit) ? "\ufffd" : unit;
    used += Buffer.byteLength(point);
    if (used > bytes) break;
    out += point;
  }
  return out;
};

/** A conversation is a channel id, plus `:<thread ts>` when the message was a mention (answered in its thread). */
const conversationOf = (channel: string, thread?: string): string =>
  thread === undefined ? channel : `${channel}:${thread}`;
const split = (conversation: string): { channel: string; thread: string | undefined } => {
  const at = conversation.indexOf(":");
  return at < 0
    ? { channel: conversation, thread: undefined }
    : { channel: conversation.slice(0, at), thread: conversation.slice(at + 1) };
};

/**
 * Slack over Socket Mode. The host holds the WebSocket (this package has no network of its own):
 * it asks for a link with `wake`, the link's address comes from `apps.connections.open` (the
 * app-level token, which the host adds from its credential store), and every Socket Mode envelope arrives through `receive`. Who may talk to the app,
 * and who may answer approvals, is decided by the host from the package settings, not here.
 */
export class SlackChannel {
  private readonly seen: string[] = [];
  private readonly host: Host;
  private readonly toHost: ToHost;
  constructor(host: Host, toHost: ToHost) {
    this.host = host;
    this.toHost = toHost;
  }

  /** A Web API client for the occurrence the host issued. */
  private async api(occurrenceId: string) {
    const config = await this.host.channelSettings(occurrenceId);
    return new Slack(
      (request) => this.host.send(occurrenceId, config, request),
      config.retryWaitSeconds * 1000,
    );
  }

  /** The host wants the link: Slack hands out a single-use wss address for the app-level token. */
  async wake({ occurrenceId }: Wake): Promise<void> {
    const { data } = await (await this.api(occurrenceId)).call(SOCKET_METHOD);
    const url = text(data["url"]);
    if (url === "") throw new SlackError("Slack gave no Socket Mode address");
    this.toHost({ method: "plugin.channel.connect", params: { url } });
  }

  /** A frame from Slack, as text. Each envelope is acknowledged first so Slack does not resend it. */
  receive(data: string): void {
    let frame: Record<string, unknown>;
    try {
      frame = record(JSON.parse(data));
    } catch {
      return;
    }
    const envelope = text(frame["envelope_id"]);
    if (envelope !== "")
      this.toHost({
        method: "plugin.channel.send",
        params: { data: JSON.stringify({ envelope_id: envelope }) },
      });
    const payload = record(frame["payload"]);
    if (frame["type"] === "events_api") this.message(payload);
    else if (frame["type"] === "interactive") this.press(payload);
  }

  private fresh(id: string): boolean {
    if (id === "") return true;
    if (this.seen.includes(id)) return false;
    this.seen.push(id);
    if (this.seen.length > MAX_SEEN) this.seen.shift();
    return true;
  }

  /** A direct message to the app, or a mention of it: people only, never a bot (that would loop). */
  private message(payload: Record<string, unknown>): void {
    const event = record(payload["event"]);
    const kind = text(event["type"]);
    const direct = kind === "message" && event["channel_type"] === "im";
    if (
      (!direct && kind !== "app_mention") ||
      text(event["bot_id"]) !== "" ||
      text(event["subtype"]) !== ""
    )
      return;
    const sender = text(event["user"]);
    const channel = text(event["channel"]);
    const body = cutBytes(
      text(event["text"])
        .replace(/^\s*<@[UW][A-Z0-9]+>\s*/u, "")
        .trim(),
      MAX_TEXT_BYTES,
    );
    if (sender === "" || channel === "" || body === "" || !this.fresh(text(payload["event_id"])))
      return;
    const thread = direct ? undefined : text(event["thread_ts"]) || text(event["ts"]) || undefined;
    this.toHost({
      method: "plugin.channel.inbound",
      params: { sender, conversation: conversationOf(channel, thread), text: body },
    });
  }

  /** An Approve or Deny button of an approval this package posted. */
  private press(payload: Record<string, unknown>): void {
    if (payload["type"] !== "block_actions") return;
    const action = record(list(payload["actions"])[0]);
    const id = text(action["action_id"]);
    if (id !== APPROVE && id !== DENY) return;
    let value: unknown;
    try {
      value = JSON.parse(text(action["value"]));
    } catch {
      return;
    }
    const [approvalId, nonce] = list(value);
    const sender = text(record(payload["user"])["id"]);
    // Where the press came from is Slack's word, not the button's: a copied button still names its own place.
    const channel = text(record(payload["channel"])["id"]);
    const thread =
      text(record(payload["container"])["thread_ts"]) ||
      text(record(payload["message"])["thread_ts"]) ||
      undefined;
    if (
      sender === "" ||
      channel === "" ||
      typeof approvalId !== "string" ||
      typeof nonce !== "string"
    )
      return;
    const conversation = conversationOf(channel, thread);
    this.toHost({
      method: "plugin.channel.answer",
      params: {
        sender,
        conversation,
        approvalId,
        nonce,
        decision: id === APPROVE ? "approve" : "deny",
      },
    });
  }

  /** The agent's answer, posted where the message came from (in its thread for a mention). */
  async reply({ occurrenceId, conversation, text: body }: Reply): Promise<void> {
    const { channel, thread } = split(conversation);
    await (await this.api(occurrenceId)).post(channel, escape(body).slice(0, MAX_REPLY), thread);
  }

  /** An approval with two buttons; the code that makes an answer count rides inside the buttons. */
  async approval(offer: Offer): Promise<void> {
    const { channel, thread } = split(offer.conversation);
    const value = JSON.stringify([offer.approvalId, offer.nonce]);
    const shown = escape(offer.summary);
    const review = shown.length <= MAX_SUMMARY;
    const minutes = Math.max(1, Math.round((offer.expiresAt - Date.now()) / 60_000));
    const heading = review
      ? `*Approval needed*\n${shown}\n_Answers once; valid for ${minutes} min._`
      : "*Approval needed*\nToo long to review here - answer on screen.";
    const button = (label: string, id: string, style: "primary" | "danger") => ({
      type: "button",
      text: { type: "plain_text", text: label },
      style,
      action_id: id,
      value,
    });
    const blocks = [
      { type: "section", text: { type: "mrkdwn", text: heading } },
      ...(review
        ? [
            {
              type: "actions",
              elements: [button("Approve", APPROVE, "primary"), button("Deny", DENY, "danger")],
            },
          ]
        : []),
    ];
    await (
      await this.api(offer.occurrenceId)
    ).call(
      "chat.postMessage",
      {
        channel,
        text: review
          ? escape(`Approval needed: ${offer.summary.slice(0, 300)}`)
          : "Approval needed: too long to review here - answer on screen.",
        blocks: JSON.stringify(blocks),
        unfurl_links: "false",
        ...(thread ? { thread_ts: thread } : {}),
      },
      true,
    );
  }
}
