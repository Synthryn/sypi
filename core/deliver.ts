/**
 * jardopi-core/deliver — fail-closed user-message delivery (T-191).
 *
 * `pi.sendUserMessage` is fire-and-forget. While the agent is streaming the host
 * QUEUES the message, but a drop is silent — an injected turn can vanish with no
 * signal. This wraps the call with a bounded confirm-poll on
 * `ctx.hasPendingMessages()` so a non-accept is observed and surfaced instead of
 * lost. When the agent is idle the message starts a turn synchronously (nothing
 * is ever "pending"), so we deliver and return without polling.
 *
 * Shared primitive (the ticket's "shared jardopi-core helper if both call sites
 * converge"): `jardopi-queue` (T-195) is the first real consumer; any extension
 * that injects a turn via `sendUserMessage` should route through here so delivery
 * stays fail-closed.
 */

/** How a queued (streaming) message is scheduled by the host. */
export type DeliverAs = "steer" | "followUp";

/** The slice of the extension API this helper needs (keeps it test-injectable). */
export interface DeliverPi {
  sendUserMessage(content: string, options?: { deliverAs?: DeliverAs }): void;
}

/** The slice of the extension context this helper needs. */
export interface DeliverCtx {
  isIdle(): boolean;
  hasPendingMessages(): boolean;
}

/** `turn` = delivered idle as an immediate turn; `queued` = confirmed pending. */
export type DeliverMode = "turn" | "queued";

/** A confirmed delivery. Failure is signalled by a thrown `MessageDeliveryError`. */
export interface DeliverResult {
  delivered: true;
  mode: DeliverMode;
}

export interface DeliverOptions {
  /** Queue mode used while the agent is streaming. Defaults to `followUp`. */
  deliverAs?: DeliverAs;
  /** Confirm-poll attempts before failing closed (queued path only). Default 10. */
  maxAttempts?: number;
  /** Yield between polls; defaults to a macrotask tick. Injectable for tests. */
  tick?: () => Promise<void>;
}

/** Raised when a queued message was never confirmed pending (fail-closed). */
export class MessageDeliveryError extends Error {
  /** The message(s) that were NOT confirmed delivered, in original order. */
  readonly remaining: readonly string[];

  constructor(remaining: readonly string[]) {
    const head = remaining[0] ?? "";
    const preview = head.length > 60 ? `${head.slice(0, 57)}...` : head;
    super(
      `message delivery not confirmed (${remaining.length} undelivered): ${JSON.stringify(preview)}`,
    );
    this.name = "MessageDeliveryError";
    this.remaining = remaining;
  }
}

const DEFAULT_MAX_ATTEMPTS = 10;

const macrotask = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Deliver one user message fail-closed. Resolves with the delivery mode on
 * success; throws `MessageDeliveryError` (carrying the message) when a queued
 * delivery is never confirmed pending.
 */
export async function deliverUserMessage(
  pi: DeliverPi,
  ctx: DeliverCtx,
  content: string,
  options: DeliverOptions = {},
): Promise<DeliverResult> {
  if (ctx.isIdle()) {
    pi.sendUserMessage(content);
    return { delivered: true, mode: "turn" };
  }
  const deliverAs = options.deliverAs ?? "followUp";
  pi.sendUserMessage(content, { deliverAs });
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const tick = options.tick ?? macrotask;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (ctx.hasPendingMessages()) return { delivered: true, mode: "queued" };
    await tick();
  }
  throw new MessageDeliveryError([content]);
}

/**
 * Deliver a FIFO batch fail-closed. Each message is confirmed before the next is
 * sent; on the first non-accept the failing message and every message after it
 * are re-prepended into the `remaining` list of the thrown `MessageDeliveryError`
 * so the caller can requeue them — nothing is silently dropped.
 */
export async function deliverBatch(
  pi: DeliverPi,
  ctx: DeliverCtx,
  batch: readonly string[],
  options: DeliverOptions = {},
): Promise<DeliverResult[]> {
  const results: DeliverResult[] = [];
  for (let index = 0; index < batch.length; index += 1) {
    const content = batch[index];
    if (content === undefined) continue;
    try {
      results.push(await deliverUserMessage(pi, ctx, content, options));
    } catch (error) {
      if (error instanceof MessageDeliveryError) {
        throw new MessageDeliveryError(batch.slice(index));
      }
      throw error;
    }
  }
  return results;
}
