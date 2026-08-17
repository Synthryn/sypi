import { describe, expect, it } from "vitest";

import {
  SerializedWriter,
  WriterError,
  type WriterSink,
  type WriterWriteResult,
} from "../src/index.ts";

function plannedSink(plan: readonly WriterWriteResult[], calls: number[]): WriterSink {
  let index = 0;
  return {
    write(bytes, offset) {
      calls.push(offset);
      const planned = plan[index];
      index += 1;
      return planned ?? { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
  };
}

describe("SyTUI serialized writer", () => {
  it("tracks short writes from the exact accepted offset", async () => {
    const calls: number[] = [];
    const writer = new SerializedWriter(
      plannedSink(
        [
          { status: "accepted", acceptedBytes: 2 },
          { status: "accepted", acceptedBytes: 2 },
          { status: "accepted", acceptedBytes: 1 },
        ],
        calls,
      ),
    );

    const receipt = await writer.submit({
      transactionId: "tx-1",
      bytes: Uint8Array.from([1, 2, 3, 4, 5]),
    });

    expect(receipt).toMatchObject({
      transactionId: "tx-1",
      outcome: "completed",
      acceptedByteOffset: 5,
      writerState: "idle",
    });
    expect(calls).toEqual([0, 2, 4]);
    expect(writer.snapshot.state).toBe("idle");
  });

  it("pauses at backpressure and resumes the same transaction", async () => {
    const calls: number[] = [];
    const writer = new SerializedWriter(
      plannedSink(
        [
          { status: "blocked", acceptedBytes: 0 },
          { status: "accepted", acceptedBytes: 3 },
        ],
        calls,
      ),
    );

    const pending = writer.submit({ transactionId: "tx-2", bytes: Uint8Array.from([1, 2, 3]) });
    await Promise.resolve();
    expect(writer.snapshot.state).toBe("backpressure");
    writer.resume();

    await expect(pending).resolves.toMatchObject({
      outcome: "completed",
      acceptedByteOffset: 3,
    });
    expect(calls).toEqual([0, 0]);
  });

  it("marks uncertain progress desynchronized and rejects ordinary output", async () => {
    const writer = new SerializedWriter(
      plannedSink(
        [
          { status: "uncertain", acceptedBytes: 1 },
          { status: "accepted", acceptedBytes: 2 },
        ],
        [],
      ),
    );

    await expect(
      writer.submit({ transactionId: "tx-3", bytes: Uint8Array.from([1, 2]) }),
    ).resolves.toMatchObject({ outcome: "desynchronized", acceptedByteOffset: 1 });
    expect(writer.snapshot.state).toBe("desynchronized");
    expect(() => writer.submit({ transactionId: "ordinary", bytes: Uint8Array.of(1) })).toThrow(
      WriterError,
    );

    writer.recover();
    await expect(
      writer.submit({ transactionId: "recovery", bytes: Uint8Array.from([1, 2]) }),
    ).resolves.toMatchObject({ outcome: "completed", acceptedByteOffset: 2 });
  });

  it("serializes queued transactions and keeps queue capacity bounded", async () => {
    const order: string[] = [];
    const sink: WriterSink = {
      write(bytes, offset) {
        order.push(`${bytes.byteLength}:${offset}`);
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
    };
    const writer = new SerializedWriter(sink, { maxQueuedTransactions: 1 });

    const first = writer.submit({ transactionId: "first", bytes: Uint8Array.of(1) });
    const second = writer.submit({ transactionId: "second", bytes: Uint8Array.of(2) });
    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(order).toEqual(["1:0", "1:0"]);
  });

  it("closes idempotently and rejects new work", async () => {
    const writer = new SerializedWriter(plannedSink([], []));

    await writer.close();
    await expect(writer.close()).resolves.toMatchObject({ state: "closed" });
    expect(() => writer.submit({ transactionId: "closed", bytes: Uint8Array.of(1) })).toThrow(
      WriterError,
    );
  });
});
