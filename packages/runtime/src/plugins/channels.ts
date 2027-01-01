import { ChannelApprovals, type ApprovalOffer } from "./channel-approvals.ts";
import { ChannelLinks } from "./channel-link.ts";
import { declaration, listed, live } from "./channel-policy.ts";
import { replyTo } from "./channel-reply.ts";
import {
  OCCURRENCE_MS,
  type ChannelFrame,
  type ChannelInstance,
  type ChannelPorts,
  type ChannelRecord,
  type ChannelSocket,
} from "./channel-types.ts";

export { channelHostAllowed, parseSenderList } from "./channel-policy.ts";
export type {
  ChannelDelivery,
  ChannelFrame,
  ChannelInstance,
  ChannelNotice,
  ChannelPorts,
  ChannelRecord,
  ChannelSocket,
} from "./channel-types.ts";

const MAX_HISTORY = 64;
const REFUSAL_WINDOW_MS = 60_000;
const MAX_REFUSALS = 5;
const MAX_DELIVERIES_IN_FLIGHT = 4;
const NO_SESSION =
  "SyPi has no open session that takes messages. Open one in SyPi, then send this again.";

/**
 * The host side of channel packages: the outbound connections it opens for them, who may talk to
 * them, which approvals a person may answer from a channel, and what it did. State is in memory only
 * and holds no timer while a channel is connected and idle.
 */
export class ChannelHub {
  private readonly ports: ChannelPorts;
  private readonly links: ChannelLinks;
  private readonly approvals: ChannelApprovals;
  private readonly inflight = new Map<string, number>();
  private readonly recent: ChannelRecord[] = [];
  /** Approval refusals recorded in the current minute, by instance (count-based, no timer). */
  private readonly refusals = new Map<string, { since: number; count: number }>();

  constructor(ports: ChannelPorts) {
    this.ports = ports;
    this.links = new ChannelLinks(
      ports,
      (...args) => this.note(...args),
      (instance, channel) => this.wake(instance, channel),
    );
    this.approvals = new ChannelApprovals(ports, (...args) => this.note(...args));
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
    let listedEntry = true;
    if (event === "approval-refused") {
      const now = this.ports.now();
      const state = this.refusals.get(instance.instanceId);
      if (!state || now - state.since >= REFUSAL_WINDOW_MS)
        this.refusals.set(instance.instanceId, { since: now, count: 1 });
      else if (++state.count > MAX_REFUSALS) {
        // One line says the rest are not listed; members cannot fill the Jobs tray. Each is still recorded.
        listedEntry = state.count === MAX_REFUSALS + 1;
        if (listedEntry) detail = "more refusals this minute are not listed";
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
    if (listedEntry) {
      this.recent.push(entry);
      if (this.recent.length > MAX_HISTORY) this.recent.shift();
    }
    this.ports.record(entry, listedEntry);
  }

  /** Any channel with senders listed and no link is asked to connect (a package started, or its settings changed). */
  attach(instance: ChannelInstance): void {
    for (const { id } of this.ports.declared(instance))
      if (listed(this.ports, instance, id, "Senders").length > 0 && !this.links.has(instance, id))
        this.wake(instance, id);
  }

  private wake(instance: ChannelInstance, channel: string): void {
    if (!live(this.ports, instance, channel)) return;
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
    if (!declaration(this.ports, instance, channel)) {
      this.note(instance, channel, "dropped", "channel not declared by the package");
      return;
    }
    switch (frame.method) {
      case "plugin.channel.connect":
        this.links.connect(instance, channel, frame.params.url);
        return;
      case "plugin.channel.send":
        this.links.send(instance, channel, frame.params.data);
        return;
      case "plugin.channel.close":
        this.links.close(instance, channel);
        return;
      case "plugin.channel.inbound":
        void this.inbound(instance, frame.params);
        return;
      case "plugin.channel.answer":
        void this.approvals.answer(instance, frame.params);
        return;
    }
  }

  /** A package ended: its connections close, its offers and runs are forgotten, its retries stop. */
  closeInstance(instanceId: string): void {
    this.links.closeInstance(instanceId);
    this.approvals.closeInstance(instanceId);
    this.inflight.delete(instanceId);
    this.refusals.delete(instanceId);
  }

  private async inbound(
    instance: ChannelInstance,
    message: Extract<ChannelFrame, { method: "plugin.channel.inbound" }>["params"],
  ): Promise<void> {
    const { channelId: channel, sender, conversation, text } = message;
    // Unknown senders get no answer at all: the channel must not confirm who is listening.
    if (!listed(this.ports, instance, channel, "Senders").includes(sender)) {
      this.note(instance, channel, "dropped", "sender is not allowed", sender);
      return;
    }
    const busy = this.inflight.get(instance.instanceId) ?? 0;
    if (busy >= MAX_DELIVERIES_IN_FLIGHT) {
      this.note(instance, channel, "dropped", "too many messages in progress", sender);
      replyTo(
        this.ports,
        instance,
        channel,
        conversation,
        "Busy with earlier messages; try again shortly.",
      );
      return;
    }
    this.inflight.set(instance.instanceId, busy + 1);
    const label = declaration(this.ports, instance, channel)?.label ?? channel;
    let started: string | undefined;
    try {
      const answer = await this.ports.deliver(
        { instance, channel, sender, text: `[via ${label} from ${sender}]\n${text}` },
        (submissionId) => {
          started = submissionId;
          this.note(instance, channel, "routed", "message delivered to the profile", sender);
          this.approvals.started(submissionId, { instance, channel, sender, conversation });
        },
      );
      if (started === undefined)
        this.note(instance, channel, "dropped", "no open session takes messages", sender);
      const failure = started === undefined ? NO_SESSION : "Could not complete that.";
      replyTo(this.ports, instance, channel, conversation, answer?.trim() || failure);
    } catch {
      replyTo(this.ports, instance, channel, conversation, "Could not complete that.");
    } finally {
      if (started !== undefined) this.approvals.finished(started);
      this.inflight.set(
        instance.instanceId,
        Math.max(0, (this.inflight.get(instance.instanceId) ?? 1) - 1),
      );
    }
  }

  offerApproval(approval: ApprovalOffer): boolean {
    return this.approvals.offer(approval);
  }

  /** The approval was settled somewhere else (the screen, a stop): its channel code is void. */
  approvalSettled(approvalId: string): void {
    this.approvals.settled(approvalId);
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
      ws.addEventListener("close", (event) => handlers.close(event.code));
    },
  };
}
