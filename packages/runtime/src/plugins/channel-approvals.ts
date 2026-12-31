import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CHANNEL_APPROVAL_SUMMARY_BYTES } from "../../../protocol/src/plugin-host-notifications.ts";
import { listed } from "./channel-policy.ts";
import { replyTo } from "./channel-reply.ts";
import {
  OCCURRENCE_MS,
  type ChannelFrame,
  type ChannelInstance,
  type ChannelNote,
  type ChannelPorts,
} from "./channel-types.ts";

const APPROVAL_TTL_MS = 5 * 60_000;
const MAX_OFFERS = 64;
const MAX_NONCE_ATTEMPTS = 3;
const MAX_DELIVERIES = 32;
/** An approval summary longer than this is never offered remotely: a person must see all of it. */
const MAX_SUMMARY = 1000;

const hash = (value: string) => createHash("sha256").update(value).digest();

interface Offer {
  readonly instanceId: string;
  readonly channel: string;
  readonly conversation: string;
  readonly digest: Buffer;
  readonly expiresAt: number;
  attempts: number;
}

/** A channel message's run while it is running: where its approvals may be offered. */
export interface Delivery {
  readonly instance: ChannelInstance;
  readonly channel: string;
  readonly sender: string;
  readonly conversation: string;
}

/** A waiting approval of a run, as the profile reports it. */
export interface ApprovalOffer {
  submissionId: string;
  approvalId: string;
  summary: string;
  /** The summary only names the action: a part of it is masked, cut or kept from the channel. */
  partial?: boolean;
}

/** Approvals a person answers from a channel: each offer carries a fresh single-use code. */
export class ChannelApprovals {
  private readonly ports: ChannelPorts;
  private readonly note: ChannelNote;
  private readonly offers = new Map<string, Offer>();
  private readonly deliveries = new Map<string, Delivery>();

  constructor(ports: ChannelPorts, note: ChannelNote) {
    this.ports = ports;
    this.note = note;
  }

  /** A channel message's run started under `submissionId`. */
  started(submissionId: string, delivery: Delivery): void {
    this.deliveries.set(submissionId, delivery);
    if (this.deliveries.size > MAX_DELIVERIES) {
      const oldest = this.deliveries.keys().next().value;
      if (oldest !== undefined) this.deliveries.delete(oldest);
    }
  }

  finished(submissionId: string): void {
    this.deliveries.delete(submissionId);
  }

  closeInstance(instanceId: string): void {
    for (const [id, offer] of this.offers)
      if (offer.instanceId === instanceId) this.offers.delete(id);
    for (const [id, delivery] of this.deliveries)
      if (delivery.instance.instanceId === instanceId) this.deliveries.delete(id);
  }

  /**
   * A waiting approval of a run a channel message started: offered to that conversation when its
   * sender may answer approvals, with a fresh single-use code. One that cannot be reviewed there in
   * full is not offered; the conversation is told to answer it in SyPi.
   */
  offer(approval: ApprovalOffer): boolean {
    const delivery = this.deliveries.get(approval.submissionId);
    if (!delivery) return false;
    const { instance, channel, sender, conversation } = delivery;
    if (
      !listed(this.ports, instance, channel, "Approvers").includes(sender) ||
      !listed(this.ports, instance, channel, "Senders").includes(sender)
    ) {
      this.note(instance, channel, "approval-refused", "sender may not answer approvals", sender);
      return false;
    }
    const tooLong =
      approval.summary.length > MAX_SUMMARY ||
      new TextEncoder().encode(approval.summary).length > CHANNEL_APPROVAL_SUMMARY_BYTES;
    if (approval.partial || tooLong) {
      const what = tooLong ? "it is too long to show here" : approval.summary;
      const text = `Approval needed: ${what}\nAnswer it in SyPi.`;
      replyTo(this.ports, instance, channel, conversation, text);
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
  settled(approvalId: string): void {
    this.offers.delete(approvalId);
  }

  async answer(
    instance: ChannelInstance,
    reply: Extract<ChannelFrame, { method: "plugin.channel.answer" }>["params"],
  ): Promise<void> {
    const { channelId: channel, sender, conversation, approvalId, nonce, decision } = reply;
    const refuse = (detail: string) => {
      this.note(instance, channel, "approval-refused", detail, sender);
      // Only a sender the channel already trusts hears why.
      if (listed(this.ports, instance, channel, "Senders").includes(sender))
        replyTo(this.ports, instance, channel, conversation, "That answer was not accepted.");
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
      !listed(this.ports, instance, channel, "Approvers").includes(sender) ||
      !listed(this.ports, instance, channel, "Senders").includes(sender)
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
    let settled: boolean;
    try {
      settled = await this.ports.decide(approvalId, decision);
    } catch {
      // The record reaches clients as is; the runtime logs the cause where it redacts.
      this.note(instance, channel, "approval-answered", "decision failed", sender);
      replyTo(
        this.ports,
        instance,
        channel,
        conversation,
        "That answer could not be applied. Answer the approval on screen.",
      );
      return;
    }
    this.note(
      instance,
      channel,
      "approval-answered",
      settled ? (decision === "approve" ? "approved once" : "denied") : "already settled",
      sender,
    );
    replyTo(
      this.ports,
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
