import {
  validateNotificationPayload,
  type NotificationIntent,
  type NotificationResult,
  type NotificationDeliveryStatus,
  type NotificationIdentity,
} from "../src/protocol.ts";

// Captured lifetime facts, not permission or a runnable delivery capability.
export type NotificationSubscription = {
  subscriptionId: string;
  identity: NotificationIdentity;
  profileId: string;
  packageInstanceId: string;
  packageGeneration: string;
};
type Lifetime = { binding: NotificationSubscription; cutoff: number; ended: boolean };
type Entry = {
  lifetime: Lifetime;
  sequence: number;
  intent: NotificationIntent;
  canonical: string;
  key: string;
  bytes: number;
  deadline: number;
  status: NotificationDeliveryStatus;
  active: boolean;
  fenced: boolean;
  completionSeen: boolean;
};
export type NotificationAdmission =
  | { outcome: "accepted" | "duplicate"; status: NotificationDeliveryStatus }
  | { outcome: "refused"; reason: "invalid" | "stale" | "overflow" | "disabled" };
export type NotificationSubmission = {
  intent: NotificationIntent;
  remainingMs: number;
};
type CancelReason = "cancelled" | "revoked" | "disabled" | "deadline";
const profileOf = (intent: NotificationIntent): string =>
  intent.source.origin.kind === "run"
    ? intent.source.origin.execution.profileId
    : intent.source.origin.profileId;
function finite(value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError("invalid monotonic time");
}

/**
 * Conditional ephemeral state only; no effects, persistence or authority checks.
 * A trusted producer must bind each occurrence to an immutable sequence within its
 * captured subscription lifetime and supply truthful no-replay cutoffs. It must
 * also issue delivery IDs never reused within the runtime incarnation. This model
 * neither authenticates these premises nor detects relabelled opaque events or
 * historical ID reuse after eligible eviction. The actual producer remains absent.
 */
export class NotificationDeliveryModel {
  private readonly lifetimes = new Map<string, Lifetime>();
  private readonly entries = new Map<string, Entry>();
  private clock = 0;
  private overflow = false;

  constructor(subscriptions: readonly NotificationSubscription[]) {
    if (subscriptions.length > 64) throw new RangeError("too many notification subscriptions");
    for (const binding of subscriptions) {
      if (this.lifetimes.has(binding.subscriptionId))
        throw new RangeError("duplicate subscription");
      // Use the shared codec to capture the common identity and identifier constraints.
      const source = validateNotificationPayload("source", {
        eventId: binding.subscriptionId,
        revision: binding.packageGeneration,
        identity: binding.identity,
        origin: {
          kind: "session",
          profileId: binding.profileId,
          configRevision: binding.packageInstanceId,
        },
        kind: "session.opened",
        relatedId: null,
        state: "completed",
      });
      this.lifetimes.set(binding.subscriptionId, {
        binding: {
          subscriptionId: source.eventId,
          identity: source.identity,
          profileId: binding.profileId,
          packageInstanceId: binding.packageInstanceId,
          packageGeneration: binding.packageGeneration,
        },
        cutoff: 0,
        ended: false,
      });
    }
  }

  private advance(now: number): void {
    finite(now);
    if (now < this.clock) throw new RangeError("monotonic time moved backwards");
    this.clock = now;
    for (const entry of this.entries.values()) {
      if (entry.deadline <= now && (entry.active || entry.status.status === "queued"))
        this.cancelEntry(entry, "deadline");
    }
  }

  /** sequence and intent.deliveryId carry the trusted-producer premises above, not proof. */
  admit(
    subscriptionId: string,
    sequence: number,
    validatedIntent: NotificationIntent,
    now: number,
    hostRemainingMs = 5000,
  ): NotificationAdmission {
    this.advance(now);
    finite(hostRemainingMs);
    if (!Number.isSafeInteger(sequence) || sequence < 1)
      return { outcome: "refused", reason: "invalid" };
    const lifetime = this.lifetimes.get(subscriptionId);
    if (!lifetime) return { outcome: "refused", reason: "invalid" };
    if (lifetime.ended) return { outcome: "refused", reason: "disabled" };
    if (sequence < lifetime.cutoff) return { outcome: "refused", reason: "stale" };
    const intent = validateNotificationPayload("intent", validatedIntent);
    const binding = lifetime.binding;
    if (
      profileOf(intent) !== binding.profileId ||
      intent.packageInstanceId !== binding.packageInstanceId ||
      intent.packageGeneration !== binding.packageGeneration ||
      JSON.stringify(intent.source.identity) !== JSON.stringify(binding.identity)
    )
      return { outcome: "refused", reason: "invalid" };
    const key = JSON.stringify([
      subscriptionId,
      intent.source.eventId,
      intent.source.revision,
      binding.profileId,
      intent.policyRevision,
      intent.channel,
      intent.destinationRevision,
    ]);
    const canonical = JSON.stringify(intent);
    for (const entry of this.entries.values()) {
      if (entry.key !== key) continue;
      return entry.canonical === canonical && entry.sequence === sequence
        ? { outcome: "duplicate", status: { ...entry.status } }
        : { outcome: "refused", reason: "invalid" };
    }
    if (this.entries.has(intent.deliveryId)) return { outcome: "refused", reason: "invalid" };
    const bytes = Buffer.byteLength(canonical);
    let profileCount = 0,
      profileBytes = 0,
      totalCount = 0,
      totalBytes = 0,
      profileStatuses = 0;
    for (const entry of this.entries.values()) {
      const own = profileOf(entry.intent) === binding.profileId;
      totalBytes += entry.bytes;
      if (own) {
        profileStatuses++;
        profileBytes += entry.bytes;
      }
      if (entry.status.status !== "queued" && !entry.active) continue;
      totalCount++;
      if (own) profileCount++;
    }
    if (
      profileCount >= 16 ||
      profileBytes + bytes > 65536 ||
      totalCount >= 64 ||
      totalBytes + bytes > 262144 ||
      profileStatuses >= 128 ||
      this.entries.size >= 1024
    ) {
      this.overflow = true;
      return { outcome: "refused", reason: "overflow" };
    }
    const status: NotificationDeliveryStatus = {
      deliveryId: intent.deliveryId,
      sourceEventId: intent.source.eventId,
      channel: intent.channel,
      status: "queued",
      reason: "none",
    };
    const entry: Entry = {
      lifetime,
      sequence,
      intent,
      canonical,
      key,
      bytes,
      deadline: now + Math.min(5000, hostRemainingMs),
      status,
      active: false,
      fenced: false,
      completionSeen: false,
    };
    this.entries.set(intent.deliveryId, entry);
    this.advance(now);
    return { outcome: "accepted", status: { ...entry.status } };
  }

  /** Marks submission started; the caller still owns all live effect/authority gates. */
  begin(
    deliveryId: string,
    now: number,
    hostSlotAvailable: boolean,
  ): NotificationSubmission | null {
    this.advance(now);
    const entry = this.entries.get(deliveryId);
    if (
      !entry ||
      entry.status.status !== "queued" ||
      !hostSlotAvailable ||
      entry.lifetime.ended ||
      [...this.entries.values()].some(
        (other) =>
          other.active && other.intent.packageInstanceId === entry.intent.packageInstanceId,
      )
    )
      return null;
    entry.active = true;
    entry.status = { ...entry.status, status: "unknown", reason: "transport" };
    return { intent: structuredClone(entry.intent), remainingMs: entry.deadline - now };
  }

  complete(
    packageGeneration: string,
    input: NotificationResult,
    now: number,
  ): "recorded" | "stale" {
    this.advance(now);
    const result = validateNotificationPayload("result", input);
    const entry = this.entries.get(result.deliveryId);
    if (
      !entry ||
      !entry.active ||
      entry.completionSeen ||
      result.instanceId !== entry.intent.packageInstanceId ||
      packageGeneration !== entry.intent.packageGeneration
    )
      return "stale";
    entry.completionSeen = true;
    entry.active = false;
    if (entry.fenced) return "stale";
    // A cancellation reply after submission started cannot certify non-submission.
    entry.status = {
      ...entry.status,
      status: result.status === "cancelled" ? "unknown" : result.status,
      reason: result.status === "cancelled" ? "cancelled" : result.reason,
    };
    return "recorded";
  }

  private cancelEntry(entry: Entry, reason: CancelReason): void {
    if (entry.active) {
      entry.fenced = true;
      entry.status = { ...entry.status, status: "unknown", reason };
    } else if (entry.status.status === "queued") {
      entry.status = { ...entry.status, status: "cancelled", reason };
    }
  }

  cancel(deliveryId: string, reason: CancelReason): void {
    const entry = this.entries.get(deliveryId);
    if (entry) this.cancelEntry(entry, reason);
  }

  stopRun(profileId: string, runId: string, generation: string): void {
    for (const entry of this.entries.values()) {
      const origin = entry.intent.source.origin;
      if (
        origin.kind === "run" &&
        origin.execution.profileId === profileId &&
        origin.execution.runId === runId &&
        origin.execution.generation === generation &&
        entry.intent.source.kind !== "run.completed" &&
        entry.intent.source.kind !== "run.failed"
      )
        this.cancelEntry(entry, "cancelled");
    }
  }

  resolveApproval(profileId: string, approvalId: string): void {
    for (const entry of this.entries.values()) {
      if (
        profileOf(entry.intent) === profileId &&
        entry.intent.source.kind === "approval.waiting" &&
        entry.intent.source.relatedId === approvalId
      )
        this.cancelEntry(entry, "cancelled");
    }
  }

  endSubscription(subscriptionId: string, reason: "disabled" | "revoked" | "disposed"): void {
    const lifetime = this.lifetimes.get(subscriptionId);
    if (!lifetime) return;
    lifetime.ended = true;
    for (const entry of this.entries.values()) {
      if (entry.lifetime === lifetime)
        this.cancelEntry(entry, reason === "disposed" ? "cancelled" : reason);
    }
  }

  /** Supplied cutoff must share the immutable occurrence-order binding; it is not authenticated here. */
  noReplayBefore(subscriptionId: string, sequence: number): void {
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new RangeError("invalid cutoff");
    const lifetime = this.lifetimes.get(subscriptionId);
    if (lifetime) lifetime.cutoff = Math.max(lifetime.cutoff, sequence);
  }

  evictCompleted(): number {
    let count = 0;
    for (const [id, entry] of this.entries) {
      if (entry.active || entry.status.status === "queued" || entry.status.status === "unknown")
        continue;
      if (!entry.lifetime.ended && entry.sequence >= entry.lifetime.cutoff) continue;
      this.entries.delete(id);
      count++;
    }
    return count;
  }

  status(deliveryId: string): NotificationDeliveryStatus | null {
    const entry = this.entries.get(deliveryId);
    return entry ? { ...entry.status } : null;
  }

  takeOverflowIndicator(): boolean {
    const value = this.overflow;
    this.overflow = false;
    return value;
  }

  // Attachment lifetimes have no ownership of shared adapter state.
  detachAttachment(): void {}
}
