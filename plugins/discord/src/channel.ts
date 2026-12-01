import { Discord } from "./api.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { list, record, text } from "./models.ts";
import {
  cutBytes,
  pieces,
  split,
  conversationOf,
  type Offer,
  type Reply,
  type ToHost,
  type Wake,
} from "./text.ts";
import { fenced, refusal } from "./writes.ts";

/** The channel id this package declares in its manifest. */
export const CHANNEL = "discord";
export const APPROVE = "sypi_approve";
export const DENY = "sypi_deny";
/** Gateway intents: guild messages (1 << 9) and direct messages (1 << 12). A mention or a DM carries its text without the privileged content intent. */
export const INTENTS = 512 + 4096;
/** Longest message text, in UTF-8 bytes, the host's frame takes. */
const MAX_TEXT_BYTES = 8192;
/** Longest summary shown whole in an approval; a longer one is answered on the screen. */
const MAX_SUMMARY = 1500;
const MAX_SEEN = 256;
const MAX_OFFERS = 64;
/** A button's custom id is at most 100 characters. */
const MAX_CUSTOM_ID = 100;
const VERSION = "?v=10&encoding=json";
/** Gateway close codes that mean "do not reconnect": authentication failed (4004) and 4010-4014 (invalid shard, sharding required, invalid API version, invalid or disallowed intents). */
const REFUSED = [4004, 4010, 4011, 4012, 4013, 4014];

export interface Pacing {
  /** The share of the first heartbeat interval to wait (the Gateway asks for a random one). */
  readonly jitter: () => number;
  /** Milliseconds to wait before a new identify after the Gateway voids a session (it asks for 1 to 5 s). */
  readonly settle: () => number;
}
const PACING: Pacing = { jitter: Math.random, settle: () => 1000 + Math.random() * 4000 };

const button = (label: string, style: number, id: string) => ({
  type: 2,
  style,
  label,
  custom_id: id,
});

/**
 * Discord over its Gateway. The host holds the WebSocket (this package opens no connection of its own):
 * it asks for a link with `wake`, this class names the address, and every Gateway frame arrives through
 * `receive`. The Gateway is spoken here: identify with the bot token, a heartbeat at the interval the
 * Gateway names (a duty of a live link, stopped when the link ends), and resume of the session after a
 * drop. Who may talk to the bot, and who may answer approvals, is decided by the host from the package
 * settings, not here.
 */
export class DiscordChannel {
  private readonly seen: string[] = [];
  /** Approvals offered here, by code, so a reply word can quote them back. */
  private readonly offers = new Map<string, { approvalId: string; conversation: string }>();
  private readonly host: Host;
  private readonly toHost: ToHost;
  private readonly pacing: Pacing;
  private token: string | undefined;
  private gateway = "";
  private session: string | undefined;
  private resumeUrl: string | undefined;
  private seq: number | null = null;
  private bot = "";
  /** Settings the Gateway side needs, as of the latest wake, reply or offer. */
  private channels: readonly string[] = [];
  private replyMode: Configuration["mentionReply"] = "reply";
  private approvers: readonly string[] = [];
  /** A digest of the Gateway and token a close code refused for good; no new link until either changes. */
  private refused: string | undefined;
  private beat: NodeJS.Timeout | undefined;
  private acked = true;
  /** Counts links, so a timer or a delayed reconnect of an older link does nothing. */
  private epoch = 0;
  /** The latest occurrence the host issued; a button press has none of its own. */
  private occurrence: { id: string; until: number } | undefined;
  constructor(host: Host, toHost: ToHost, pacing: Pacing = PACING) {
    this.host = host;
    this.toHost = toHost;
    this.pacing = pacing;
  }

  private remember({ occurrenceId, remainingMs }: Wake): void {
    this.occurrence = { id: occurrenceId, until: Date.now() + remainingMs };
  }

  /** A REST client for the occurrence the host issued. */
  private async api(wake: Wake): Promise<{ api: Discord; config: Configuration }> {
    this.remember(wake);
    const config = await this.host.channelSettings(wake.occurrenceId);
    this.settings(config);
    return {
      config,
      api: new Discord(
        (request) => this.host.send(wake.occurrenceId, config, request),
        config.retryWaitSeconds * 1000,
      ),
    };
  }

  private settings(config: Configuration): void {
    this.gateway = config.gateway;
    this.channels = config.channels;
    this.replyMode = config.mentionReply;
    this.approvers = config.approvers;
  }

  /** The host wants the link: read the token, then open the Gateway (the session's own address after a drop). */
  async wake(wake: Wake): Promise<void> {
    this.remember(wake);
    const config = await this.host.channelSettings(wake.occurrenceId);
    this.settings(config);
    const token = await this.host.token(wake.occurrenceId);
    // The same token at the same Gateway was refused (bad token, intents, sharding): asking again only repeats it.
    if (this.refused === refusal(this.gateway, token)) return;
    this.refused = undefined;
    this.token = token;
    this.connect();
  }

  private connect(): void {
    this.stop();
    this.toHost({
      method: "plugin.channel.connect",
      params: {
        url: `${(this.resumeUrl ?? this.gateway).replace(/\/+$/u, "")}/${VERSION}`,
      },
    });
  }

  /** The link ended (`code` is the Gateway's close code): no heartbeat, no token kept. The session survives for the host's next wake, unless the Gateway refused this login for good. */
  closed(code?: number): void {
    if (code !== undefined && REFUSED.includes(code) && this.token !== undefined)
      this.refused = refusal(this.gateway, this.token);
    this.stop();
    this.token = undefined;
  }

  private stop(): void {
    this.epoch++;
    clearTimeout(this.beat);
    this.beat = undefined;
  }

  private frame(op: number, d: unknown): void {
    this.toHost({ method: "plugin.channel.send", params: { data: JSON.stringify({ op, d }) } });
  }

  /** Opens a new link; a session the Gateway voided is forgotten first. */
  private reconnect(resumable: boolean): void {
    if (!resumable) {
      this.session = undefined;
      this.resumeUrl = undefined;
      this.seq = null;
    }
    this.stop();
    const link = this.epoch;
    setTimeout(
      () => {
        if (this.epoch === link && this.token !== undefined) this.connect();
      },
      resumable ? 0 : this.pacing.settle(),
    ).unref();
  }

  /** The next heartbeat in `ms`; an interval whose last beat was never acknowledged means a dead link. */
  private schedule(ms: number, interval: number): void {
    const link = this.epoch;
    this.beat = setTimeout(() => {
      if (this.epoch !== link) return;
      if (!this.acked) return this.reconnect(true);
      this.acked = false;
      this.frame(1, this.seq);
      this.schedule(interval, interval);
    }, ms);
  }

  /** A frame from the Gateway, as text. */
  receive(data: string): void {
    let message: Record<string, unknown>;
    try {
      message = record(JSON.parse(data));
    } catch {
      return;
    }
    const d = message["d"];
    switch (message["op"]) {
      case 0:
        if (typeof message["s"] === "number") this.seq = message["s"];
        this.dispatch(text(message["t"]), record(d));
        return;
      case 1:
        this.frame(1, this.seq);
        return;
      case 7:
        this.reconnect(true);
        return;
      case 9:
        this.reconnect(d === true);
        return;
      case 10:
        this.hello(Number(record(d)["heartbeat_interval"]));
        return;
      case 11:
        this.acked = true;
        return;
    }
  }

  /** The Gateway's first frame: start beating, then resume the session or identify. */
  private hello(interval: number): void {
    if (this.token === undefined || !Number.isFinite(interval) || interval <= 0) return;
    this.stop();
    this.acked = true;
    this.schedule(interval * this.pacing.jitter(), interval);
    if (this.session !== undefined)
      this.frame(6, { token: this.token, session_id: this.session, seq: this.seq });
    else
      this.frame(2, {
        token: this.token,
        intents: INTENTS,
        properties: { os: process.platform, browser: "sypi", device: "sypi" },
      });
  }

  /** A resume address is kept only when it is where the manifest's hosts allow a link: the configured Gateway's own host, or a `wss:` Discord one. */
  private trusted(address: string): boolean {
    try {
      const url = new URL(address);
      const home = new URL(this.gateway);
      return (
        (url.protocol === home.protocol && url.host === home.host) ||
        (url.protocol === "wss:" && url.hostname.endsWith(".discord.gg"))
      );
    } catch {
      return false;
    }
  }

  private dispatch(kind: string, d: Record<string, unknown>): void {
    if (kind === "READY") {
      this.session = text(d["session_id"]) || undefined;
      const resume = text(d["resume_gateway_url"]);
      this.resumeUrl = this.trusted(resume) ? resume : undefined;
      this.bot = text(record(d["user"])["id"]);
    } else if (kind === "MESSAGE_CREATE") this.message(d);
    else if (kind === "INTERACTION_CREATE") this.press(d);
  }

  private fresh(id: string): boolean {
    if (id === "") return true;
    if (this.seen.includes(id)) return false;
    this.seen.push(id);
    if (this.seen.length > MAX_SEEN) this.seen.shift();
    return true;
  }

  /** A direct message to the bot, or a mention of it: people only, never a bot (that would loop). */
  private message(d: Record<string, unknown>): void {
    const author = record(d["author"]);
    const sender = text(author["id"]);
    const channel = text(d["channel_id"]);
    const id = text(d["id"]);
    const direct = text(d["guild_id"]) === "";
    // Type 0 is a message, 19 a reply; joins, pins and the like are not for the agent.
    if (
      sender === "" ||
      channel === "" ||
      author["bot"] === true ||
      text(d["webhook_id"]) !== "" ||
      (d["type"] !== 0 && d["type"] !== 19)
    )
      return;
    if (!direct) {
      if (this.bot === "" || !list(d["mentions"]).some((m) => text(record(m)["id"]) === this.bot))
        return;
      if (this.channels.length > 0 && !this.channels.includes(channel)) return;
    }
    const body = cutBytes(
      text(d["content"])
        .replaceAll(new RegExp(`<@!?${this.bot || "0"}>`, "gu"), "")
        .trim(),
      MAX_TEXT_BYTES,
    );
    if (body === "" || !this.fresh(id)) return;
    const word = /^(approve|deny)\s+(\S+)$/iu.exec(body);
    const code = word?.[2];
    const offer = code === undefined ? undefined : this.offers.get(code);
    // A reply word quotes the offer's code; the answer is for the offer's own conversation (a mention's reply
    // or a thread has its own message id), and only from the place the offer was posted in.
    const home = offer !== undefined && split(offer.conversation).channel === channel;
    if (word && code !== undefined && offer && home) {
      this.toHost({
        method: "plugin.channel.answer",
        params: {
          sender,
          conversation: offer.conversation,
          approvalId: offer.approvalId,
          nonce: code,
          decision: word[1]?.toLowerCase() === "approve" ? "approve" : "deny",
        },
      });
      return;
    }
    const conversation = conversationOf(
      channel,
      direct || this.replyMode === "channel" ? undefined : id || undefined,
    );
    this.toHost({ method: "plugin.channel.inbound", params: { sender, conversation, text: body } });
  }

  /** An Approve or Deny button of an approval this package posted. */
  private press(d: Record<string, unknown>): void {
    const data = record(d["data"]);
    const parts = text(data["custom_id"]).split(":");
    const kind = parts[0];
    if (d["type"] !== 3 || (kind !== APPROVE && kind !== DENY) || parts.length < 3) return;
    const nonce = parts.at(-1) ?? "";
    const approvalId = parts.slice(1, -1).join(":");
    const sender = text(record(record(d["member"])["user"])["id"]) || text(record(d["user"])["id"]);
    // Where the press came from is Discord's word, not the button's: a copied button still names its own place.
    const channel = text(d["channel_id"]);
    const reference = text(record(record(d["message"])["message_reference"])["message_id"]);
    if (sender === "" || channel === "" || nonce === "" || approvalId === "") return;
    this.toHost({
      method: "plugin.channel.answer",
      params: {
        sender,
        conversation: conversationOf(channel, reference || undefined),
        approvalId,
        nonce,
        decision: kind === APPROVE ? "approve" : "deny",
      },
    });
    if (this.approvers.includes(sender)) void this.acknowledge(text(d["id"]), text(d["token"]));
  }

  /**
   * Discord wants the press acknowledged within 3 s. A press has no occurrence of its own, so this uses
   * the latest one the host issued while it still lasts; without it the answer still counts but
   * Discord shows the button as failed. Never fatal.
   */
  private async acknowledge(interaction: string, token: string): Promise<void> {
    const live = this.occurrence;
    if (!live || Date.now() >= live.until || interaction === "" || token === "") return;
    try {
      const { api } = await this.api({
        occurrenceId: live.id,
        remainingMs: live.until - Date.now(),
      });
      await api.acknowledge(interaction, token);
    } catch {
      // The decision was sent already; only Discord's "failed" mark is at stake.
    }
  }

  /** The agent's answer, posted where the message came from (as a reply for a mention). */
  async reply(reply: Reply): Promise<void> {
    const { channel, reply: to } = split(reply.conversation);
    const { api } = await this.api(reply);
    let first = to;
    for (const piece of pieces(reply.text)) {
      await api.post(channel, piece, first);
      first = undefined;
    }
  }

  /** An approval with two buttons; the code that makes an answer count rides inside the buttons and is also shown in the text, for a reply. */
  async approval(offer: Offer): Promise<void> {
    const { channel, reply } = split(offer.conversation);
    const review = offer.summary.length <= MAX_SUMMARY;
    const minutes = Math.max(1, Math.round((offer.expiresAt - Date.now()) / 60_000));
    const ids = [APPROVE, DENY].map((kind) => `${kind}:${offer.approvalId}:${offer.nonce}`);
    const buttons = review && ids.every((id) => id.length <= MAX_CUSTOM_ID);
    const content = !review
      ? "**Approval needed**\nToo long to review here - answer on screen."
      : `**Approval needed**\n${fenced(offer.summary)}\n` +
        (buttons
          ? `Answers once; valid for ${minutes} min. Press a button, or reply \`approve ${offer.nonce}\` or \`deny ${offer.nonce}\`.`
          : `Answers once; valid for ${minutes} min. Reply \`approve ${offer.nonce}\` or \`deny ${offer.nonce}\`.`);
    const { api } = await this.api(offer);
    if (review) {
      if (this.offers.size >= MAX_OFFERS) this.offers.delete(this.offers.keys().next().value ?? "");
      this.offers.set(offer.nonce, {
        approvalId: offer.approvalId,
        conversation: offer.conversation,
      });
    }
    await api.post(
      channel,
      content,
      reply,
      buttons
        ? [
            {
              type: 1,
              components: [button("Approve", 3, ids[0] ?? ""), button("Deny", 4, ids[1] ?? "")],
            },
          ]
        : undefined,
    );
  }
}
