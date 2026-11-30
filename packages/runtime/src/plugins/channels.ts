import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  CHANNEL_APPROVAL_SUMMARY_BYTES,
  CHANNEL_TEXT_BYTES,
  type PluginHostNotification,
} from "../../../protocol/src/plugin-host-contract.ts";
import type { PluginManifestChannel } from "../../../protocol/src/schemas/plugin-manifest.ts";

type Notice<M extends PluginHostNotification["method"]> = Extract<
  PluginHostNotification,
  { method: M }
>["params"];
type FromPlugin = Extract<
  PluginHostNotification,
  {
    method:
      | "plugin.channel.connect"
      | "plugin.channel.send"
      | "plugin.channel.close"
      | "plugin.channel.inbound"
      | "plugin.channel.answer";
  }
>;
/** What a package sends about its channel; the instance is the one that sent it. */
export type ChannelFrame = FromPlugin;
/** What the host tells a package about its channel, without the instance id the host fills in. */
export type ChannelNotice =
  | { method: "plugin.channel.event"; params: Omit<Notice<"plugin.channel.event">, "instanceId"> }
  | { method: "plugin.channel.wake"; params: Omit<Notice<"plugin.channel.wake">, "instanceId"> }
  | { method: "plugin.channel.reply"; params: Omit<Notice<"plugin.channel.reply">, "instanceId"> }
  | {
      method: "plugin.channel.approval";
      params: Omit<Notice<"plugin.channel.approval">, "instanceId">;
    };

export interface ChannelInstance {
  readonly instanceId: string;
  readonly digest: string;
  readonly profileId: string;
  readonly origin: string;
  readonly packageId: string;
}

/** One thing the channel surface did, for the person to read: never a message text, token or address. */
export interface ChannelRecord {
  readonly at: number;
  readonly profileId: string;
  readonly package: string;
  readonly channel: string;
  readonly sender?: string;
  readonly event:
    | "connected"
    | "closed"
    | "connect-refused"
    | "dropped"
    | "routed"
    | "approval-offered"
    | "approval-answered"
    | "approval-refused";
  readonly detail: string;
}

/** The far end of the host's outbound connection (the platform WebSocket, or a test's). */
export interface ChannelSocket {
  send(data: string): void;
  close(): void;
  /** Registers the three things a link can tell: it opened, a text frame came, it ended. */
  listen(handlers: { open(): void; message(data: string): void; close(): void }): void;
}

export interface ChannelDelivery {
  readonly instance: ChannelInstance;
  readonly channel: string;
  readonly sender: string;
  /** The routed message, marked with where it came from. */
  readonly text: string;
}

export interface ChannelPorts {
  now(): number;
  /** The channels the instance's reviewed manifest declares. */
  declared(instance: ChannelInstance): readonly PluginManifestChannel[];
  /** The profile's package settings for the instance's package, as saved now. */
  settings(instance: ChannelInstance): unknown;
  /** Runs the message as a turn of the instance's profile; `started` names its submission. */
  deliver(
    input: ChannelDelivery,
    started: (submissionId: string) => void,
  ): Promise<string | undefined>;
  /** Answers a waiting approval once, as allow-once or deny; false when it is no longer waiting. */
  decide(approvalId: string, decision: "approve" | "deny"): Promise<boolean>;
  notify(instanceId: string, notice: ChannelNotice): void;
  /** A short-lived effect occurrence the package may use for one wake, reply or offer. */
  occurrence(instanceId: string, ms: number): string | undefined;
  /** `listed` is false for a refusal past the cap: audit it, but add no line to the person's tray. */
  record(entry: ChannelRecord, listed: boolean): void;
  open(url: URL): ChannelSocket;
  /** Takes secrets out of text the host sends into a channel; the same redaction the screen gets. */
  redact(text: string): string;
  /** Development only: a plain `ws:` link to this machine is allowed. Never on in production. */
  readonly loopbackDevelopment: boolean;
}

const MAX_DATA = 32768;
const OCCURRENCE_MS = 60_000;
const APPROVAL_TTL_MS = 5 * 60_000;
const MAX_OFFERS = 64;
const MAX_DELIVERIES = 4;
const MAX_NONCE_ATTEMPTS = 3;
const MAX_LIST = 64;
/** An approval summary longer than this is never offered remotely: a person must see all of it. */
const MAX_SUMMARY = 1000;
const REFUSAL_WINDOW_MS = 60_000;
const MAX_REFUSALS = 5;
const BACKOFF_MS = [2_000, 10_000, 30_000, 60_000, 120_000];

interface Offer {
  readonly instanceId: string;
  readonly channel: string;
  readonly conversation: string;
  readonly digest: Buffer;
  readonly expiresAt: number;
  attempts: number;
}
interface Delivery {
  readonly instance: ChannelInstance;
  readonly channel: string;
  readonly sender: string;
  readonly conversation: string;
}
interface Link {
  readonly socket: ChannelSocket;
  readonly instance: ChannelInstance;
  open: boolean;
}

/** `value` cut to at most `bytes` UTF-8 bytes on a code-point boundary (a frame carries bytes, not characters). */
function cutBytes(value: string, bytes: number): string {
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
}

const hash = (value: string) => createHash("sha256").update(value).digest();

/** Ids a person typed into a text setting: separated by commas or spaces, bounded. */
export function parseSenderList(value: unknown): readonly string[] {
  if (typeof value !== "string") return [];
  return [...new Set(value.split(/[\s,]+/u).filter((id) => id !== "" && id.length <= 256))].slice(
    0,
    MAX_LIST,
  );
}

/** Whether `host` is one of the declared patterns: an exact name, or `*.suffix` for a subdomain of suffix. */
export function channelHostAllowed(host: string, patterns: readonly string[]): boolean {
  const name = host.toLowerCase().replace(/^\[|\]$/gu, "");
  return patterns.some((pattern) =>
    pattern.startsWith("*.") ? name.endsWith(pattern.slice(1)) : name === pattern,
  );
}

const loopback = (host: string) =>
  host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/u.test(host);

/**
 * The host side of channel packages: the outbound connections it opens for them, who may talk to
 * them, which approvals a person may answer from a channel, and what it did. State is in memory only
 * and holds no timer while a channel is connected and idle.
 */
export class ChannelHub {
  private readonly links = new Map<string, Link>();
  private readonly offers = new Map<string, Offer>();
  private readonly deliveries = new Map<string, Delivery>();
  private readonly inflight = new Map<string, number>();
  private readonly retries = new Map<
    string,
    { attempts: number; timer?: NodeJS.Timeout | undefined }
  >();
  private readonly recent: ChannelRecord[] = [];
  /** Approval refusals recorded in the current minute, by instance (count-based, no timer). */
  private readonly refusals = new Map<string, { since: number; count: number }>();
  private readonly ports: ChannelPorts;
  constructor(ports: ChannelPorts) {
    this.ports = ports;
  }

  /** The latest things done, oldest first (at most 64). */
  history(): readonly ChannelRecord[] {
    return this.recent;
  }

  private note(
    instance: ChannelInstance,
    channel: string,
    event: ChannelRecord["event"],
    detail: string,
    sender?: string,
  ) {
    let listed = true;
    if (event === "approval-refused") {
      const now = this.ports.now();
      const state = this.refusals.get(instance.instanceId);
      if (!state || now - state.since >= REFUSAL_WINDOW_MS)
        this.refusals.set(instance.instanceId, { since: now, count: 1 });
      else if (++state.count > MAX_REFUSALS) {
        // One line says the rest are not listed; members cannot fill the Jobs tray. Each is still recorded.
        listed = state.count === MAX_REFUSALS + 1;
        if (listed) detail = "more refusals this minute are not listed";
      }
    }
    const entry: ChannelRecord = {
      at: this.ports.now(),
      profileId: instance.profileId,
      package: `${instance.origin}/${instance.packageId}`,
      channel,
      ...(sender === undefined ? {} : { sender }),
      event,
      detail,
    };
    if (listed) {
      this.recent.push(entry);
      if (this.recent.length > 64) this.recent.shift();
    }
    this.ports.record(entry, listed);
  }

  private list(instance: ChannelInstance, channel: string, kind: "Senders" | "Approvers") {
    const settings = this.ports.settings(instance);
    return parseSenderList(
      settings !== null && typeof settings === "object"
        ? (settings as Record<string, unknown>)[`${channel}${kind}`]
        : undefined,
    );
  }
  private declaration(instance: ChannelInstance, channel: string) {
    return this.ports.declared(instance).find((item) => item.id === channel);
  }
  /** The channel is still allowed to talk: the package is enabled with its grant, and someone may send. */
  private live(instance: ChannelInstance, channel: string): boolean {
    return (
      this.declaration(instance, channel) !== undefined &&
      this.list(instance, channel, "Senders").length > 0
    );
  }

  /** A package started: any channel with senders listed is asked to connect. */
  attach(instance: ChannelInstance): void {
    for (const { id } of this.ports.declared(instance))
      if (this.list(instance, id, "Senders").length > 0) this.wake(instance, id);
  }

  private wake(instance: ChannelInstance, channel: string): void {
    if (!this.live(instance, channel)) return;
    const occurrenceId = this.ports.occurrence(instance.instanceId, OCCURRENCE_MS);
    if (occurrenceId === undefined) return;
    this.ports.notify(instance.instanceId, {
      method: "plugin.channel.wake",
      params: { channelId: channel, occurrenceId, remainingMs: OCCURRENCE_MS },
    });
  }

  /** The package's frame, as the instance that sent it. Refusals are recorded, never thrown. */
  handle(instance: ChannelInstance, frame: ChannelFrame): void {
    const channel = frame.params.channelId;
    if (!this.declaration(instance, channel)) {
      this.note(instance, channel, "dropped", "channel not declared by the package");
      return;
    }
    switch (frame.method) {
      case "plugin.channel.connect":
        this.connect(instance, channel, frame.params.url);
        return;
      case "plugin.channel.send": {
        const key = this.key(instance, channel);
        const link = this.links.get(key);
        if (!this.live(instance, channel)) this.drop(key);
        else if (link?.open) link.socket.send(frame.params.data);
        return;
      }
      case "plugin.channel.close":
        this.drop(this.key(instance, channel));
        return;
      case "plugin.channel.inbound":
        void this.inbound(instance, frame.params);
        return;
      case "plugin.channel.answer":
        void this.answer(instance, frame.params);
        return;
    }
  }

  private key(instance: ChannelInstance, channel: string) {
    return `${instance.instanceId}\u0000${channel}`;
  }

  private connect(instance: ChannelInstance, channel: string, address: string): void {
    const refuse = (detail: string) => this.note(instance, channel, "connect-refused", detail);
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      refuse("address is not valid");
      return;
    }
    const secure = url.protocol === "wss:";
    if (
      (!secure &&
        !(url.protocol === "ws:" && this.ports.loopbackDevelopment && loopback(url.hostname))) ||
      url.username ||
      url.password
    ) {
      refuse("only wss: addresses without credentials are allowed");
      return;
    }
    const declared = this.declaration(instance, channel);
    if (!declared || !channelHostAllowed(url.hostname, declared.hosts)) {
      refuse(`host ${url.hostname} is not declared by the package`);
      return;
    }
    if (this.list(instance, channel, "Senders").length === 0) {
      refuse("no sender is allowed for this channel");
      return;
    }
    const key = this.key(instance, channel);
    this.drop(key);
    const socket = this.ports.open(url);
    const link: Link = { socket, instance, open: false };
    this.links.set(key, link);
    socket.listen({
      open: () => {
        link.open = true;
        this.retries.delete(key);
        this.note(instance, channel, "connected", `connected to ${url.hostname}`);
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "open" },
        });
      },
      message: (data) => {
        if (this.links.get(key) !== link) return;
        // Revoked, disabled or emptied since the link opened: it ends here, nothing is relayed.
        if (!this.live(instance, channel)) {
          this.drop(key);
          this.note(instance, channel, "closed", "channel is no longer allowed");
          return;
        }
        if (Buffer.byteLength(data) > MAX_DATA) {
          this.note(instance, channel, "dropped", "a frame over the size limit was discarded");
          return;
        }
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "message", data },
        });
      },
      close: () => {
        if (this.links.get(key) !== link) return;
        this.links.delete(key);
        this.note(instance, channel, "closed", "connection ended");
        this.ports.notify(instance.instanceId, {
          method: "plugin.channel.event",
          params: { channelId: channel, kind: "closed" },
        });
        this.retry(instance, channel);
      },
    });
  }

  /** The next wake after a backoff; stops after the last step until the package is attached again. */
  private retry(instance: ChannelInstance, channel: string): void {
    const key = this.key(instance, channel);
    const state = this.retries.get(key) ?? { attempts: 0 };
    const delay = BACKOFF_MS[state.attempts];
    if (delay === undefined) {
      this.retries.delete(key);
      return;
    }
    clearTimeout(state.timer);
    state.attempts += 1;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      if (!this.links.has(key)) this.wake(instance, channel);
    }, delay);
    state.timer.unref();
    this.retries.set(key, state);
  }

  private drop(key: string): void {
    const link = this.links.get(key);
    if (!link) return;
    this.links.delete(key);
    link.socket.close();
  }

  /** A package ended: its connections close, its offers and runs are forgotten, its retries stop. */
  closeInstance(instanceId: string): void {
    for (const [key, link] of this.links)
      if (link.instance.instanceId === instanceId) this.drop(key);
    for (const [key, state] of this.retries)
      if (key.startsWith(`${instanceId}\u0000`)) {
        clearTimeout(state.timer);
        this.retries.delete(key);
      }
    for (const [id, offer] of this.offers)
      if (offer.instanceId === instanceId) this.offers.delete(id);
    for (const [id, delivery] of this.deliveries)
      if (delivery.instance.instanceId === instanceId) this.deliveries.delete(id);
    this.inflight.delete(instanceId);
    this.refusals.delete(instanceId);
  }

  private reply(instance: ChannelInstance, channel: string, conversation: string, text: string) {
    const occurrenceId = this.ports.occurrence(instance.instanceId, OCCURRENCE_MS);
    if (occurrenceId === undefined) return;
    this.ports.notify(instance.instanceId, {
      method: "plugin.channel.reply",
      params: {
        channelId: channel,
        conversation,
        text: cutBytes(this.ports.redact(text), CHANNEL_TEXT_BYTES),
        occurrenceId,
        remainingMs: OCCURRENCE_MS,
      },
    });
  }

  private async inbound(
    instance: ChannelInstance,
    message: Extract<ChannelFrame, { method: "plugin.channel.inbound" }>["params"],
  ): Promise<void> {
    const { channelId: channel, sender, conversation, text } = message;
    // Unknown senders get no answer at all: the channel must not confirm who is listening.
    if (!this.list(instance, channel, "Senders").includes(sender)) {
      this.note(instance, channel, "dropped", "sender is not allowed", sender);
      return;
    }
    const busy = this.inflight.get(instance.instanceId) ?? 0;
    if (busy >= MAX_DELIVERIES) {
      this.note(instance, channel, "dropped", "too many messages in progress", sender);
      this.reply(instance, channel, conversation, "Busy with earlier messages; try again shortly.");
      return;
    }
    this.inflight.set(instance.instanceId, busy + 1);
    this.note(instance, channel, "routed", "message delivered to the profile", sender);
    const label = this.declaration(instance, channel)?.label ?? channel;
    let started: string | undefined;
    try {
      const answer = await this.ports.deliver(
        { instance, channel, sender, text: `[via ${label} from ${sender}]\n${text}` },
        (submissionId) => {
          started = submissionId;
          this.deliveries.set(submissionId, { instance, channel, sender, conversation });
          if (this.deliveries.size > 32) {
            const oldest = this.deliveries.keys().next().value;
            if (oldest !== undefined) this.deliveries.delete(oldest);
          }
        },
      );
      this.reply(instance, channel, conversation, answer?.trim() || "Could not complete that.");
    } catch {
      this.reply(instance, channel, conversation, "Could not complete that.");
    } finally {
      if (started !== undefined) this.deliveries.delete(started);
      this.inflight.set(
        instance.instanceId,
        Math.max(0, (this.inflight.get(instance.instanceId) ?? 1) - 1),
      );
    }
  }

  /**
   * A waiting approval of a run a channel message started: offered to that conversation when its
   * sender may answer approvals, with a fresh single-use code. Nothing else is ever offered.
   */
  offerApproval(approval: {
    submissionId: string;
    approvalId: string;
    summary: string;
    /** The action's arguments are redacted or cut, so the summary is not the whole of what would run. */
    partial?: boolean;
  }): boolean {
    const delivery = this.deliveries.get(approval.submissionId);
    if (!delivery) return false;
    const { instance, channel, sender, conversation } = delivery;
    // An approval answered from a channel must be reviewable there in full; otherwise only the screen may answer.
    if (
      approval.partial ||
      approval.summary.length > MAX_SUMMARY ||
      new TextEncoder().encode(approval.summary).length > CHANNEL_APPROVAL_SUMMARY_BYTES
    )
      return false;
    if (
      !this.list(instance, channel, "Approvers").includes(sender) ||
      !this.list(instance, channel, "Senders").includes(sender)
    ) {
      this.note(instance, channel, "approval-refused", "sender may not answer approvals", sender);
      return false;
    }
    const now = this.ports.now();
    for (const [id, offer] of this.offers) if (offer.expiresAt <= now) this.offers.delete(id);
    if (this.offers.size >= MAX_OFFERS) {
      const oldest = this.offers.keys().next().value;
      if (oldest !== undefined) this.offers.delete(oldest);
    }
    const occurrenceId = this.ports.occurrence(instance.instanceId, OCCURRENCE_MS);
    if (occurrenceId === undefined) return false;
    const nonce = randomBytes(16).toString("base64url");
    const expiresAt = now + APPROVAL_TTL_MS;
    this.offers.set(approval.approvalId, {
      instanceId: instance.instanceId,
      channel,
      conversation,
      digest: hash(nonce),
      expiresAt,
      attempts: 0,
    });
    this.ports.notify(instance.instanceId, {
      method: "plugin.channel.approval",
      params: {
        channelId: channel,
        conversation,
        approvalId: approval.approvalId,
        nonce,
        summary: approval.summary,
        expiresAt,
        occurrenceId,
        remainingMs: OCCURRENCE_MS,
      },
    });
    this.note(instance, channel, "approval-offered", `offered ${approval.approvalId}`, sender);
    return true;
  }

  /** The approval was settled somewhere else (the screen, a stop): its channel code is void. */
  approvalSettled(approvalId: string): void {
    this.offers.delete(approvalId);
  }

  private async answer(
    instance: ChannelInstance,
    reply: Extract<ChannelFrame, { method: "plugin.channel.answer" }>["params"],
  ): Promise<void> {
    const { channelId: channel, sender, conversation, approvalId, nonce, decision } = reply;
    const refuse = (detail: string) => {
      this.note(instance, channel, "approval-refused", detail, sender);
      // Only a sender the channel already trusts hears why.
      if (this.list(instance, channel, "Senders").includes(sender))
        this.reply(instance, channel, conversation, "That answer was not accepted.");
    };
    const offer = this.offers.get(approvalId);
    if (!offer) return refuse("no such waiting approval");
    if (
      offer.instanceId !== instance.instanceId ||
      offer.channel !== channel ||
      offer.conversation !== conversation
    )
      return refuse("answer came from another channel or conversation");
    if (
      !this.list(instance, channel, "Approvers").includes(sender) ||
      !this.list(instance, channel, "Senders").includes(sender)
    )
      return refuse("sender may not answer approvals");
    if (offer.expiresAt <= this.ports.now()) {
      this.offers.delete(approvalId);
      return refuse("the code expired");
    }
    if (!timingSafeEqual(hash(nonce), offer.digest)) {
      if (++offer.attempts >= MAX_NONCE_ATTEMPTS) this.offers.delete(approvalId);
      return refuse("wrong code");
    }
    // Single use: the code is spent before the decision is made, whatever happens next.
    this.offers.delete(approvalId);
    let settled = false;
    try {
      settled = await this.ports.decide(approvalId, decision);
    } catch {
      settled = false;
    }
    this.note(
      instance,
      channel,
      "approval-answered",
      settled ? (decision === "approve" ? "approved once" : "denied") : "already settled",
      sender,
    );
    this.reply(
      instance,
      channel,
      conversation,
      settled
        ? decision === "approve"
          ? "Approved once."
          : "Denied."
        : "That approval was already settled.",
    );
  }
}

/** The platform WebSocket as the host's channel link: text frames only, no listener, no redirect. */
export function openWebSocket(url: URL): ChannelSocket {
  const ws = new WebSocket(url);
  return {
    send: (data) => ws.send(data),
    close: () => ws.close(),
    listen: (handlers) => {
      ws.addEventListener("open", () => handlers.open());
      ws.addEventListener("message", (event) => {
        if (typeof event.data === "string") handlers.message(event.data);
      });
      // An error is always followed by a close event; that one ends the link.
      ws.addEventListener("close", () => handlers.close());
    },
  };
}
