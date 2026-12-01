import {
  encodePublicRequest,
  parsePublicNotification,
  parsePublicResult,
  PUBLIC_BOOTSTRAP_LIMITS,
  type PublicNotification,
} from "../../protocol/src/public-session-contract.ts";
import { PublicContractError } from "../../protocol/src/public-session-errors.ts";
import { PublicReplayCursor } from "../../protocol/src/public-session-replay.ts";
import {
  type PublicEventEnvelope,
  type PublicIdentity,
  type PublicLimits,
  type PublicSnapshot,
} from "../../protocol/src/public-session-methods.ts";

type Repair =
  | Extract<PublicNotification, { method: "runtime.session.repair" }>["params"]["reason"]
  | "snapshot-required"
  | "replay-discontinuity";
type Received = "applied" | "duplicate" | "covered-by-snapshot" | "repair-required" | "ignored";

function sameIdentity(left: PublicIdentity, right: PublicIdentity): boolean {
  return (
    left.runtimeId === right.runtimeId &&
    left.historyId === right.historyId &&
    left.sessionId === right.sessionId
  );
}

// One caller-owned authenticated connection lifetime; retained data never installs action bindings.
export class PublicSessionHistory {
  readonly #attachmentId: string;
  readonly #subscriptionId: string;
  readonly #identity: PublicIdentity;
  readonly #limits: PublicLimits;
  #snapshot: PublicSnapshot | undefined;
  #cursor: PublicReplayCursor | undefined;
  #events: PublicEventEnvelope[] = [];
  #pending: PublicEventEnvelope[] = [];
  #lostThrough = 0n;
  #repair: Repair | null = "snapshot-required";
  #closed = false;

  constructor(
    attachmentId: string,
    subscriptionId: string,
    identity: PublicIdentity,
    selected: PublicLimits = PUBLIC_BOOTSTRAP_LIMITS,
  ) {
    const captured = { ...selected };
    encodePublicRequest(
      "client.session.subscribe",
      "0",
      { attachmentId, identity, afterCursor: "0" },
      captured,
    );
    encodePublicRequest("client.session.unsubscribe", "0", { subscriptionId }, captured);
    this.#attachmentId = attachmentId;
    this.#subscriptionId = subscriptionId;
    this.#identity = { ...identity };
    this.#limits = captured;
  }

  get state(): {
    readonly closed: boolean;
    readonly repair: Repair | null;
    readonly snapshot: PublicSnapshot | undefined;
    readonly events: readonly PublicEventEnvelope[];
    readonly cursor: string | undefined;
  } {
    return {
      closed: this.#closed,
      repair: this.#repair,
      snapshot: structuredClone(this.#snapshot),
      events: structuredClone(this.#events),
      cursor: this.#cursor?.cursor,
    };
  }

  installSnapshot(frame: Uint8Array, expectedRequestId: string): void {
    if (this.#closed) throw new Error("public session history closed");
    const parsed = parsePublicResult(
      "client.session.snapshot",
      frame,
      expectedRequestId,
      this.#limits,
    );
    if (parsed.attachmentId !== this.#attachmentId)
      throw new Error("public session history attachment mismatch");
    if (!sameIdentity(parsed.snapshot.identity, this.#identity))
      throw new Error("public session history identity mismatch");
    const cursor = new PublicReplayCursor(parsed.snapshot);
    const floor = BigInt(parsed.snapshot.cursor);
    if (floor < this.#lostThrough || floor < BigInt(this.#snapshot?.cursor ?? "0")) {
      this.#repair = "replay-discontinuity";
      throw new Error("public session history snapshot requires repair");
    }
    const events: PublicEventEnvelope[] = [];
    const tail = [...this.#events, ...this.#pending].toSorted((left, right) => {
      const a = BigInt(left.cursor);
      const b = BigInt(right.cursor);
      return a < b ? -1 : a > b ? 1 : 0;
    });
    try {
      for (const event of tail) {
        if (cursor.apply(event) === "applied") {
          if (events.length >= this.#limits.collectionEntries) {
            this.#repair = "overflow";
            throw new Error("public session history snapshot requires repair");
          }
          events.push(event);
        }
      }
    } catch (error) {
      if (!(error instanceof PublicContractError)) throw error;
      this.#repair = "replay-discontinuity";
      throw new Error("public session history snapshot requires repair", { cause: error });
    }
    // Keep only canonical snapshot data, never the response or its attachment-local viewBindings.
    this.#snapshot = parsed.snapshot;
    this.#cursor = cursor;
    this.#events = events;
    this.#pending = [];
    this.#lostThrough = 0n;
    this.#repair = null;
  }

  receive(frame: Uint8Array): Received {
    if (this.#closed) return "ignored";
    const notification = parsePublicNotification(frame, this.#limits);
    if (notification.params.subscriptionId !== this.#subscriptionId) return "ignored";
    const identity =
      notification.method === "runtime.session.event"
        ? notification.params.frame.identity
        : notification.params.identity;
    if (!sameIdentity(identity, this.#identity)) {
      this.#repair = "history-changed";
      return "repair-required";
    }
    if (notification.method === "runtime.session.repair") {
      this.#repair = notification.params.reason;
      return "repair-required";
    }
    const event = notification.params.frame;
    if (this.#repair !== null || !this.#cursor) {
      this.#buffer(event);
      return "repair-required";
    }
    // Capacity applies only to potential additions; the cursor still decides duplicate/covered cases.
    if (
      this.#events.length >= this.#limits.collectionEntries &&
      BigInt(event.cursor) > BigInt(this.#cursor.cursor)
    ) {
      this.#repair = "overflow";
      this.#buffer(event);
      return "repair-required";
    }
    try {
      const result = this.#cursor.apply(event);
      if (result === "applied") this.#events.push(event);
      return result;
    } catch (error) {
      if (!(error instanceof PublicContractError)) throw error;
      this.#repair = "replay-discontinuity";
      this.#buffer(event);
      return "repair-required";
    }
  }

  #buffer(event: PublicEventEnvelope): void {
    // Both collections are capped; one watermark covers any discarded repair-window range.
    if (this.#pending.length < this.#limits.collectionEntries) this.#pending.push(event);
    else if (BigInt(event.cursor) > this.#lostThrough) this.#lostThrough = BigInt(event.cursor);
  }

  // Local reader detachment only, not remote unsubscribe, cancellation, or descendant cleanup.
  close(): void {
    this.#closed = true;
  }
}
