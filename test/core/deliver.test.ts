import { describe, expect, it } from "vitest";
import { deliverBatch, deliverUserMessage, MessageDeliveryError } from "../../core/deliver.ts";

interface Sent {
  content: string;
  deliverAs: "steer" | "followUp" | undefined;
}

/** A fake pi + ctx pair with scriptable idle / pending behaviour. */
function fakes(opts: {
  idle: boolean;
  /** Pending states returned on successive `hasPendingMessages()` calls. */
  pending: boolean[];
}): {
  pi: { sendUserMessage: (c: string, o?: { deliverAs?: "steer" | "followUp" }) => void };
  ctx: { isIdle: () => boolean; hasPendingMessages: () => boolean };
  sent: Sent[];
} {
  const sent: Sent[] = [];
  let poll = 0;
  return {
    sent,
    pi: {
      sendUserMessage: (content, options): void => {
        sent.push({ content, deliverAs: options?.deliverAs });
      },
    },
    ctx: {
      isIdle: (): boolean => opts.idle,
      hasPendingMessages: (): boolean => {
        const value = opts.pending[poll] ?? opts.pending[opts.pending.length - 1] ?? false;
        poll += 1;
        return value;
      },
    },
  };
}

const noTick = (): Promise<void> => Promise.resolve();

describe("core/deliver deliverUserMessage", () => {
  it("delivers idle as an immediate turn without polling", async () => {
    const { pi, ctx, sent } = fakes({ idle: true, pending: [false] });
    const result = await deliverUserMessage(pi, ctx, "go");
    expect(result).toEqual({ delivered: true, mode: "turn" });
    expect(sent).toEqual([{ content: "go", deliverAs: undefined }]);
  });

  it("confirms a queued message via hasPendingMessages while streaming", async () => {
    const { pi, ctx, sent } = fakes({ idle: false, pending: [true] });
    const result = await deliverUserMessage(pi, ctx, "steer me", {
      deliverAs: "steer",
      tick: noTick,
    });
    expect(result).toEqual({ delivered: true, mode: "queued" });
    expect(sent).toEqual([{ content: "steer me", deliverAs: "steer" }]);
  });

  it("defaults queued delivery to followUp", async () => {
    const { pi, ctx, sent } = fakes({ idle: false, pending: [true] });
    await deliverUserMessage(pi, ctx, "later", { tick: noTick });
    expect(sent[0]?.deliverAs).toBe("followUp");
  });

  it("fails closed when the host never queues the message", async () => {
    const { pi, ctx } = fakes({ idle: false, pending: [false] });
    await expect(
      deliverUserMessage(pi, ctx, "dropped", { maxAttempts: 3, tick: noTick }),
    ).rejects.toBeInstanceOf(MessageDeliveryError);
  });

  it("carries the undelivered message on the error", async () => {
    const { pi, ctx } = fakes({ idle: false, pending: [false] });
    const err = await deliverUserMessage(pi, ctx, "dropped", {
      maxAttempts: 2,
      tick: noTick,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessageDeliveryError);
    expect((err as MessageDeliveryError).remaining).toEqual(["dropped"]);
  });
});

describe("core/deliver deliverBatch", () => {
  it("delivers a whole batch FIFO when every message is confirmed", async () => {
    const { pi, ctx, sent } = fakes({ idle: false, pending: [true, true, true] });
    const results = await deliverBatch(pi, ctx, ["a", "b", "c"], { tick: noTick });
    expect(results).toHaveLength(3);
    expect(sent.map((s) => s.content)).toEqual(["a", "b", "c"]);
  });

  it("re-prepends the failing message and the rest on non-accept", async () => {
    // "a" confirms, "b" never queues, "c" is never sent.
    const { pi, ctx, sent } = fakes({ idle: false, pending: [true, false, false] });
    const err = await deliverBatch(pi, ctx, ["a", "b", "c"], {
      maxAttempts: 2,
      tick: noTick,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MessageDeliveryError);
    expect((err as MessageDeliveryError).remaining).toEqual(["b", "c"]);
    expect(sent.map((s) => s.content)).toEqual(["a", "b"]);
  });
});
