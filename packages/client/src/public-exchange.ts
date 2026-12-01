import { randomUUID } from "node:crypto";
import { parseRpcEnvelope } from "../../protocol/src/rpc-envelope.ts";
import {
  encodePublicFailure,
  encodePublicRequest,
  parsePublicFailure,
  parsePublicNotification,
  parsePublicResult,
  PUBLIC_BOOTSTRAP_LIMITS,
  type PublicNotification,
} from "../../protocol/src/public-session-contract.ts";
import {
  type PublicLimits,
  type PublicMethod,
  type PublicParams,
  type PublicResult,
} from "../../protocol/src/public-session-methods.ts";

type Failure = ReturnType<typeof parsePublicFailure>;
type Received =
  | { readonly kind: "settled" }
  | { readonly kind: "ignored" }
  | { readonly kind: "notification"; readonly notification: PublicNotification }
  | { readonly kind: "failure"; readonly failure: Failure };

interface Pending {
  result(frame: Uint8Array): void;
  reject(error: Error): void;
}

export class PublicExchangeFailure extends Error {
  readonly failure: Failure;

  constructor(failure: Failure) {
    super("public request failed");
    this.failure = failure;
  }
}

// Correlation and validated data only; transport authentication and all authority stay with callers.
export class PublicExchange {
  readonly #limits: PublicLimits;
  readonly #incarnation: string;
  readonly #maximumSequence: bigint;
  readonly #pending: Map<string, Pending>;
  #sequence = 0n;
  #closed = false;

  constructor(selected: PublicLimits = PUBLIC_BOOTSTRAP_LIMITS) {
    const captured = { ...selected };
    // A null-ID inert failure exercises the canonical limits schema without needing any identifier.
    encodePublicFailure(null, { code: -32000, message: "" }, captured);
    // This internal consumer retains the full UUID; smaller valid wire limits are unsupported here.
    if (captured.identifierBytes < 38) {
      throw new RangeError("public exchange requires at least 38 identifier bytes");
    }
    this.#limits = captured;
    this.#maximumSequence = 10n ** BigInt(captured.identifierBytes - 37) - 1n;
    this.#incarnation = randomUUID();
    this.#pending = new Map();
  }

  prepare<M extends PublicMethod>(
    method: M,
    params: PublicParams<M>,
  ): {
    readonly id: string;
    readonly frame: Uint8Array;
    readonly result: Promise<PublicResult<M>>;
  } {
    if (this.#closed) throw new Error("public exchange closed");
    if (this.#pending.size >= 64) throw new Error("public exchange pending limit reached");
    if (this.#sequence === this.#maximumSequence) {
      throw new Error("public exchange correlation capacity exhausted");
    }
    const sequence = this.#sequence + 1n;
    const id = `${this.#incarnation}:${sequence}`;
    const frame = encodePublicRequest(method, id, params, this.#limits);
    this.#sequence = sequence;
    const result = new Promise<PublicResult<M>>((resolve, reject) => {
      this.#pending.set(id, {
        result: (reply) => resolve(parsePublicResult(method, reply, id, this.#limits)),
        reject,
      });
    });
    return { id, frame, result };
  }

  receive(frame: Uint8Array): Received {
    if (this.#closed) return { kind: "ignored" };
    try {
      if (frame.byteLength > this.#limits.frameBytes) throw new SyntaxError();
      const envelope = parseRpcEnvelope(frame);
      if (envelope.kind === "notification") {
        return { kind: "notification", notification: parsePublicNotification(frame, this.#limits) };
      }
      if (envelope.kind === "request") throw new SyntaxError();
      if ("error" in envelope) {
        const failure = parsePublicFailure(frame, this.#limits);
        const pending = failure.id === null ? undefined : this.#pending.get(failure.id);
        if (!pending || failure.id === null) return { kind: "failure", failure };
        this.#pending.delete(failure.id);
        pending.reject(new PublicExchangeFailure(failure));
        return { kind: "settled" };
      }
      const pending = typeof envelope.id === "string" ? this.#pending.get(envelope.id) : undefined;
      if (!pending) return { kind: "ignored" };
      pending.result(frame);
      if (typeof envelope.id === "string") this.#pending.delete(envelope.id);
      return { kind: "settled" };
    } catch {
      throw new SyntaxError("invalid public exchange frame");
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const pending of this.#pending.values())
      pending.reject(new Error("public exchange closed"));
    this.#pending.clear();
  }
}
