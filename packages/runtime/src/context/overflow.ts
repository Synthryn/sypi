import {
  compactProviderRequest,
  publishProviderOverflow,
  type CompactProviderRequestInput,
} from "./compaction.ts";

// Provider refusals that mean "the request was too large", as opposed to any other 400.
const MESSAGE_PATTERNS: readonly RegExp[] = [
  /prompt is too long/i, // Anthropic
  /token count.*exceeds|exceeds the maximum number of tokens/i, // Gemini
  /input is too long|too many input tokens/i, // Bedrock
  /maximum context length/i, // OpenAI-compatible
];

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;

/** True when an HTTP refusal says the input exceeded the model's context: structured fields first, message text last. */
export function isContextOverflow(status: number, body: string): boolean {
  if (status === 413) return true;
  if (status !== 400) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // A body that is not JSON is matched as plain text below.
  }
  const root = record(parsed);
  const error = record(root?.["error"]) ?? root;
  if (
    error?.["code"] === "context_length_exceeded" ||
    error?.["type"] === "context_length_exceeded"
  )
    return true;
  const message = typeof error?.["message"] === "string" ? error["message"] : root ? "" : body;
  return MESSAGE_PATTERNS.some((pattern) => pattern.test(message));
}

/** Turns whose owner found a model to send them to on overflow, with the owner's check that it still can. */
const promotionOffers = new WeakMap<object, () => boolean>();

/**
 * Offers a turn's overflow to a larger-window model: its first refusal then ends the turn instead of compacting,
 * if `stillValid` still holds at that moment. It is asked at refusal time, as the turn may have changed since admission.
 */
export const offerPromotion = (admission: object, stillValid: () => boolean): void =>
  void promotionOffers.set(admission, stillValid);

/**
 * Wraps a turn's provider fetcher to notice an overflow refusal, and allows exactly one
 * compact-and-retry per request: a second overflow in a row is final.
 */
export class OverflowRecovery {
  #hit = false;
  #retrying = false;
  readonly #base: typeof fetch | undefined;
  readonly #signal: AbortSignal | undefined;
  readonly #promote: (() => boolean) | undefined;
  /** Set when the last refusal ended the turn for a larger model instead of compacting. */
  promoted = false;

  constructor(base: typeof fetch | undefined, signal: AbortSignal | undefined, admission: object) {
    this.#base = base;
    this.#signal = signal;
    this.#promote = promotionOffers.get(admission);
  }

  /** The fetcher to hand to the model request. */
  readonly fetcher: typeof fetch = async (input, init) => {
    const reply = await (this.#base ?? fetch)(input, init);
    this.#hit = false;
    if (!reply.ok) {
      const body = await reply
        .clone()
        .text()
        .catch(() => "");
      this.#hit = isContextOverflow(reply.status, body);
    }
    return reply;
  };

  /** The request last sent, as compacted; the readback names it if the provider refuses it again. */
  #sent: CompactProviderRequestInput | undefined;

  /** Compacts a model request, as a known overflow when it is the retry after a refusal. */
  async compact(input: CompactProviderRequestInput): ReturnType<typeof compactProviderRequest> {
    const compacted = await compactProviderRequest(
      this.#retrying ? { ...input, overflow: true } : input,
    );
    this.#sent = { ...input, body: compacted.body };
    return compacted;
  }

  /**
   * After a model request: `none` (carry on), `retry` (compact and resend once), `refuse` (give up). A refusal is
   * `promoted` when it ends the turn for a larger model: only when offered, and before any request got a reply.
   * A stopped turn is never retried; the caller's own stop handling takes over.
   * A refused request's response is kept with the turn's responses either way.
   */
  settle<T>(
    response: T | undefined,
    responses: T[],
    mayRetry: boolean,
  ): "none" | "retry" | "refuse" {
    const hit = this.#hit && !this.#signal?.aborted;
    this.#hit = false;
    if (!hit) {
      this.#retrying = false;
      return "none";
    }
    const promote =
      this.#promote !== undefined && !this.#retrying && responses.length === 0 && this.#promote();
    if (response !== undefined) responses.push(response);
    if (promote) {
      this.promoted = true;
      return "refuse";
    }
    if (this.#retrying || !mayRetry) {
      if (this.#sent !== undefined) publishProviderOverflow(this.#sent);
      return "refuse";
    }
    this.#retrying = true;
    return "retry";
  }
}
