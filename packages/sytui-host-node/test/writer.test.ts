import { describe, expect, it } from "vitest";

import {
  SerializedWriter,
  SYNCHRONIZED_OUTPUT_DISABLE_BYTES,
  WriterError,
  type WriterSink,
  type WriterWriteResult,
} from "../src/index.ts";

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
  reject(reason: unknown): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  let rejectPromise: ((reason: unknown) => void) | undefined;
  const promise = new Promise<Value>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("missing deferred resolver");
      resolvePromise(value);
    },
    reject(reason) {
      if (rejectPromise === undefined) throw new Error("missing deferred rejecter");
      rejectPromise(reason);
    },
  };
}

async function settleMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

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

function partialThenFailSink(writes: Uint8Array[]): WriterSink {
  let calls = 0;
  return {
    write(bytes, offset) {
      writes.push(bytes.slice(offset));
      calls += 1;
      if (calls === 1) return { status: "accepted", acceptedBytes: 8 };
      throw new Error("sink failure");
    },
  };
}

function partialThenFailWithShortRecoverySink(writes: Uint8Array[]): WriterSink {
  let calls = 0;
  return {
    write(bytes, offset) {
      writes.push(bytes.slice(offset));
      calls += 1;
      if (calls === 1) return { status: "accepted", acceptedBytes: 8 };
      if (calls === 2) throw new Error("sink failure");
      return { status: "accepted", acceptedBytes: Math.min(2, bytes.byteLength - offset) };
    },
  };
}

function partialThenThrowingRecoverySink(
  pending: Deferred<WriterWriteResult>,
  writes: Uint8Array[],
): WriterSink {
  let calls = 0;
  return {
    write(bytes, offset) {
      writes.push(bytes.slice(offset));
      calls += 1;
      if (calls === 1) return pending.promise;
      if (calls === 2) throw new Error("sink failure");
      return {
        get acceptedBytes(): number {
          throw new Error("malformed recovery result");
        },
        status: "accepted",
      };
    },
  };
}

function uncertainZeroRecoverySink(writes: Uint8Array[]): WriterSink {
  let calls = 0;
  return {
    write(bytes, offset) {
      writes.push(bytes.slice(offset));
      calls += 1;
      if (calls === 1) return { status: "uncertain", acceptedBytes: 0 };
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
  };
}

describe("SyTUI serialized writer", () => {
  it("best-effort disables synchronized output after partial sink failure", async () => {
    const writes: Uint8Array[] = [];
    const writer = new SerializedWriter(partialThenFailSink(writes));

    await expect(
      writer.submit({
        transactionId: "sync-failure",
        bytes: Uint8Array.from({ length: 12 }, (_, index) => index),
        recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES),
      }),
    ).resolves.toMatchObject({ outcome: "failed", acceptedByteOffset: 8 });
    expect(writes.at(-1)).toEqual(Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES));
  });

  it("completes synchronized recovery across short writes", async () => {
    const writes: Uint8Array[] = [];
    const writer = new SerializedWriter(partialThenFailWithShortRecoverySink(writes));

    await expect(
      writer.submit({
        transactionId: "sync-short-recovery",
        bytes: Uint8Array.from({ length: 12 }, (_, index) => index),
        recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES),
      }),
    ).resolves.toMatchObject({ outcome: "failed", acceptedByteOffset: 8 });
    expect(writes.slice(2).map((bytes) => bytes.byteLength)).toEqual([8, 6, 4, 2]);
  });

  it("counts recovery bytes against the transaction limit", () => {
    const writer = new SerializedWriter(plannedSink([], []), { maxTransactionBytes: 4 });

    expect(() =>
      writer.submit({
        transactionId: "sync-budget",
        bytes: Uint8Array.of(1),
        recoveryBytes: Uint8Array.from({ length: 4 }, () => 0),
      }),
    ).toThrowError(WriterError);
  });

  it("settles admitted work when recovery validation throws", async () => {
    const pending = deferred<WriterWriteResult>();
    const writes: Uint8Array[] = [];
    const writer = new SerializedWriter(partialThenThrowingRecoverySink(pending, writes));
    const active = writer.submit({
      transactionId: "recovery-malformed-active",
      bytes: Uint8Array.from([1, 2]),
      recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES),
    });

    await settleMicrotasks();
    const queued = writer.submit({
      transactionId: "recovery-malformed-queued",
      bytes: Uint8Array.of(3),
    });
    pending.resolve({ status: "accepted", acceptedBytes: 1 });

    await expect(Promise.all([active, queued])).resolves.toMatchObject([
      { transactionId: "recovery-malformed-active", outcome: "failed", acceptedByteOffset: 1 },
      { transactionId: "recovery-malformed-queued", outcome: "failed", acceptedByteOffset: 0 },
    ]);
    expect(writer.snapshot).toMatchObject({
      state: "failed",
      queuedTransactions: 0,
      queuedBytes: 0,
      activeTransactionId: null,
    });
  });

  it("attempts recovery after uncertain zero-byte progress", async () => {
    const writes: Uint8Array[] = [];
    const writer = new SerializedWriter(uncertainZeroRecoverySink(writes));

    await expect(
      writer.submit({
        transactionId: "uncertain-zero-recovery",
        bytes: Uint8Array.of(1),
        recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES),
      }),
    ).resolves.toMatchObject({ outcome: "desynchronized", acceptedByteOffset: 0 });
    expect(writes[1]).toEqual(Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES));
  });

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

  it("settles admitted work when a sink returns a malformed result", async () => {
    const malformed: WriterWriteResult = {
      get acceptedBytes(): number {
        throw new Error("malformed accepted byte count");
      },
      status: "accepted",
    };
    const writer = new SerializedWriter({
      write: () => malformed,
    });

    const active = writer.submit({ transactionId: "malformed-active", bytes: Uint8Array.of(1) });
    const queued = writer.submit({ transactionId: "malformed-queued", bytes: Uint8Array.of(2) });
    const receipts = await Promise.all([active, queued]);

    expect(receipts).toMatchObject([
      {
        transactionId: "malformed-active",
        outcome: "failed",
        acceptedByteOffset: 0,
        writerState: "failed",
        error: { code: "SYTUI_WRITER_INVALID_RESULT" },
      },
      {
        transactionId: "malformed-queued",
        outcome: "failed",
        acceptedByteOffset: 0,
        writerState: "failed",
        error: { code: "SYTUI_WRITER_INVALID_RESULT" },
      },
    ]);
    expect(writer.snapshot).toMatchObject({
      state: "failed",
      queuedTransactions: 0,
      queuedBytes: 0,
      activeTransactionId: null,
    });
    await expect(writer.close()).resolves.toMatchObject({ state: "closed" });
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

  it("keeps a close state after an in-flight write resolves", async () => {
    const pending = deferred<WriterWriteResult>();
    const calls: string[] = [];
    let sinkClosed = false;
    const writer = new SerializedWriter({
      write(bytes, offset) {
        calls.push(`${bytes.byteLength}:${offset}`);
        return pending.promise;
      },
      close() {
        sinkClosed = true;
      },
    });

    const submission = writer.submit({ transactionId: "close-race", bytes: Uint8Array.of(1) });
    await settleMicrotasks();
    const closing = writer.close();
    expect(writer.snapshot.state).toBe("closed");
    expect(sinkClosed).toBe(false);

    pending.resolve({ status: "accepted", acceptedBytes: 1 });
    await expect(submission).resolves.toMatchObject({
      outcome: "failed",
      acceptedByteOffset: 1,
      writerState: "closed",
      error: { code: "SYTUI_WRITER_CLOSED" },
    });
    await expect(closing).resolves.toMatchObject({ state: "closed" });
    expect(calls).toEqual(["1:0"]);
    expect(sinkClosed).toBe(true);
  });

  it("joins concurrent close calls until sink teardown completes", async () => {
    const sinkClosed = deferred<void>();
    let closeCalls = 0;
    const writer = new SerializedWriter({
      write(bytes, offset) {
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
      close() {
        closeCalls += 1;
        return sinkClosed.promise;
      },
    });

    const first = writer.close();
    await settleMicrotasks();
    const second = writer.close();

    expect(second).toBe(first);
    expect(closeCalls).toBe(1);

    const secondSettled = second.then(() => true);
    await settleMicrotasks();
    expect(await Promise.race([secondSettled, Promise.resolve(false)])).toBe(false);

    sinkClosed.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([
      {
        state: "closed",
        queuedTransactions: 0,
        queuedBytes: 0,
        activeTransactionId: null,
        activeAcceptedByteOffset: 0,
      },
      {
        state: "closed",
        queuedTransactions: 0,
        queuedBytes: 0,
        activeTransactionId: null,
        activeAcceptedByteOffset: 0,
      },
    ]);
  });

  it("shares same-turn close callers before sink teardown starts", async () => {
    const sinkClosed = deferred<void>();
    let closeCalls = 0;
    const writer = new SerializedWriter({
      write(bytes, offset) {
        return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
      },
      close() {
        closeCalls += 1;
        return sinkClosed.promise;
      },
    });

    const first = writer.close();
    const second = writer.close();

    expect(second).toBe(first);
    expect(closeCalls).toBe(0);
    await settleMicrotasks();
    expect(closeCalls).toBe(1);

    sinkClosed.resolve();
    await expect(first).resolves.toMatchObject({ state: "closed" });
  });

  it("does not tear down a sink before a reentrant write settles", async () => {
    const pending = deferred<WriterWriteResult>();
    let nestedClose: Promise<unknown> | undefined;
    let closeCalls = 0;
    const sink: WriterSink = {
      write() {
        nestedClose = writer.close();
        return pending.promise;
      },
      close() {
        closeCalls += 1;
      },
    };
    const writer = new SerializedWriter(sink);

    const submission = writer.submit({ transactionId: "reentrant-close", bytes: Uint8Array.of(1) });
    await settleMicrotasks();
    const closing = writer.close();

    expect(nestedClose).toBe(closing);
    expect(closeCalls).toBe(0);
    pending.resolve({ status: "accepted", acceptedBytes: 1 });

    await expect(submission).resolves.toMatchObject({
      outcome: "failed",
      acceptedByteOffset: 1,
      writerState: "closed",
    });
    await expect(closing).resolves.toMatchObject({ state: "closed" });
    expect(closeCalls).toBe(1);
  });

  it("keeps a suspend state when uncertain progress resolves late", async () => {
    const pending = deferred<WriterWriteResult>();
    const writer = new SerializedWriter({
      write() {
        return pending.promise;
      },
    });

    const submission = writer.submit({
      transactionId: "suspend-uncertain",
      bytes: Uint8Array.of(1),
    });
    await settleMicrotasks();
    writer.suspend();
    pending.resolve({ status: "uncertain", acceptedBytes: 1 });

    await expect(submission).resolves.toMatchObject({
      outcome: "failed",
      acceptedByteOffset: 1,
      writerState: "suspended",
      error: { code: "SYTUI_WRITER_DESYNCHRONIZED" },
    });
    expect(writer.snapshot.state).toBe("suspended");
  });

  it.each([
    {
      name: "sink rejection",
      expectedCode: "SYTUI_WRITER_SINK_FAILURE",
      expectedOffsets: [0, 0, 0],
      settle(pending: Deferred<WriterWriteResult>): void {
        pending.reject(new Error("sink rejected"));
      },
    },
    {
      name: "invalid result",
      expectedCode: "SYTUI_WRITER_INVALID_RESULT",
      expectedOffsets: [0, 0, 0],
      settle(pending: Deferred<WriterWriteResult>): void {
        pending.resolve({ status: "accepted", acceptedBytes: 0 });
      },
    },
    {
      name: "uncertain progress",
      expectedCode: "SYTUI_WRITER_DESYNCHRONIZED",
      expectedOffsets: [1, 0, 0],
      settle(pending: Deferred<WriterWriteResult>): void {
        pending.resolve({ status: "uncertain", acceptedBytes: 1 });
      },
    },
  ])("fails all admitted queued work exactly once after $name during suspend", async (scenario) => {
    const pending = deferred<WriterWriteResult>();
    const writer = new SerializedWriter({
      write() {
        return pending.promise;
      },
    });

    const active = writer.submit({ transactionId: "active", bytes: Uint8Array.of(1) });
    await settleMicrotasks();
    const queued = [
      writer.submit({ transactionId: "queued-1", bytes: Uint8Array.of(2) }),
      writer.submit({ transactionId: "queued-2", bytes: Uint8Array.of(3) }),
    ];
    writer.suspend();
    scenario.settle(pending);

    const receipts = await Promise.all([active, ...queued]);
    expect(receipts).toHaveLength(3);
    expect(receipts.map((receipt) => receipt.transactionId)).toEqual([
      "active",
      "queued-1",
      "queued-2",
    ]);
    for (const [index, receipt] of receipts.entries()) {
      expect(receipt.outcome).toBe("failed");
      expect(receipt.acceptedByteOffset).toBe(scenario.expectedOffsets[index]);
      expect(receipt.writerState).toBe("suspended");
      expect(receipt.error?.code).toBe(scenario.expectedCode);
    }
    expect(writer.snapshot).toMatchObject({
      state: "suspended",
      queuedTransactions: 0,
      queuedBytes: 0,
      activeTransactionId: null,
    });
  });

  it("keeps a suspend state after an in-flight write resolves", async () => {
    const pending = deferred<WriterWriteResult>();
    const writer = new SerializedWriter({
      write(bytes, offset) {
        return pending.promise.then((result) => ({
          ...result,
          acceptedBytes: Math.min(result.acceptedBytes, bytes.byteLength - offset),
        }));
      },
    });

    const submission = writer.submit({ transactionId: "suspend-race", bytes: Uint8Array.of(1) });
    await settleMicrotasks();
    writer.suspend();
    pending.resolve({ status: "accepted", acceptedBytes: 1 });

    await expect(submission).resolves.toMatchObject({
      outcome: "completed",
      acceptedByteOffset: 1,
      writerState: "suspended",
    });
    expect(writer.snapshot.state).toBe("suspended");
    writer.resume();
    await expect(writer.flush()).resolves.toMatchObject({ state: "idle" });
  });
});
