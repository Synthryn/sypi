import {
  InputParser,
  SerializedWriter,
  type InputParserFeedResult,
  type WriterSink,
} from "@sytui/host-node";
import { createRetainedHost } from "@sytui/core";

import { type NamedPerformanceExecution, type PerformanceClock } from "./performance-budgets.ts";

const PARSER_FLOOD_BYTES = 16_384;
const PARSER_FEED_BYTES = 1_024;
const WRITER_BYTES = 1_024;
const IDLE_TICKS_PER_INTERVAL = 8;

export function runIdle(nowMicros: PerformanceClock): NamedPerformanceExecution {
  const scheduler = createRetainedHost(1n, { viewport: { columns: 20, rows: 4 } });
  const opened = scheduler.open();
  if (!opened.ok) throw new Error(`idle scheduler open returned ${opened.error.code}`);
  const started = nowMicros();
  let idleTicks = 0;
  let idleFrames = 0;
  while (idleTicks < IDLE_TICKS_PER_INTERVAL) {
    const before = scheduler.state.scheduler;
    const settled = scheduler.reduceNext();
    if (!settled.ok) throw new Error(`idle scheduler reduce returned ${settled.error.code}`);
    const after = settled.value.state.scheduler;
    if (
      before.lastCompletedBuildId !== after.lastCompletedBuildId &&
      after.lastCompletedBuildId !== null
    ) {
      idleFrames += 1;
    }
    idleTicks += 1;
  }
  const disposed = scheduler.dispose();
  if (!disposed.ok) throw new Error(`idle scheduler dispose returned ${disposed.error.code}`);
  const finished = nowMicros();
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) {
    throw new Error("idle scheduler returned a non-monotonic measurement interval");
  }
  return {
    correctness: {
      idleFrames,
      invalidation: false,
    },
    metrics: { bytes: 0, idleFrames, operations: idleTicks },
    variant: "retained-scheduler-idle-window",
  };
}

export function runParserFlood(): NamedPerformanceExecution {
  const parser = new InputParser({
    limits: {
      maxCsiBytes: 64,
      maxEventsPerFeed: 64,
      maxInputBytes: PARSER_FEED_BYTES,
      maxSequenceBytes: 128,
    },
  });
  const source = Uint8Array.from({ length: PARSER_FLOOD_BYTES }, (_, index) =>
    index % 7 === 0 ? 0xff : index % 11 === 0 ? 0x1b : 0x61,
  );
  const pending: PendingParserChunk[] = [{ bytes: source, continuation: null }];
  let acceptedBytes = 0;
  let eventCount = 0;
  let errorCount = 0;
  let parserChunks = 0;
  let queuePeak = pending.length;
  let timestamp = 0;
  while (pending.length > 0) {
    const pendingChunk = pending.shift();
    if (pendingChunk === undefined) continue;
    if (pendingChunk.bytes.byteLength === 0) {
      if (pendingChunk.continuation !== null) {
        const next = pendingChunk.continuation.next();
        pending.unshift({ bytes: next.bytes, continuation: next.continuation });
      }
      continue;
    }
    timestamp += 1;
    const result = parser.feed(pendingChunk.bytes, { atMs: timestamp });
    parserChunks += 1;
    acceptedBytes += result.acceptedByteOffset;
    eventCount += result.length;
    errorCount += result.filter((event) => event.type === "error").length;
    if (pendingChunk.continuation !== null) {
      const next = pendingChunk.continuation.next();
      pending.unshift({ bytes: next.bytes, continuation: next.continuation });
    }
    if (result.remainder.byteLength > 0 || result.remainderContinuation !== null) {
      pending.unshift({
        bytes: result.remainder,
        continuation: result.remainderContinuation,
      });
    }
    queuePeak = Math.max(queuePeak, pending.length);
    if (parserChunks > PARSER_FLOOD_BYTES) {
      throw new Error("parser flood did not drain its bounded remainder");
    }
  }
  const snapshot = parser.snapshot;
  return {
    correctness: {
      acceptedBytes,
      eventCount,
      errorCount,
      parserState: snapshot.state,
      quarantinedBytes: snapshot.quarantinedBytes,
    },
    metrics: {
      acceptedBytes,
      bytes: source.byteLength,
      errors: errorCount,
      events: eventCount,
      operations: parserChunks,
      parserChunks,
      queuePeak,
      remainderBytes: 0,
    },
    variant: "bounded-input-parser-flood-replay",
  };
}

interface PendingParserChunk {
  readonly bytes: Uint8Array;
  readonly continuation: InputParserFeedResult["remainderContinuation"];
}

export async function runPartialWriter(): Promise<NamedPerformanceExecution> {
  const calls: number[] = [];
  let writes = 0;
  const sink: WriterSink = {
    write(bytes, offset) {
      calls.push(offset);
      writes += 1;
      const remaining = bytes.byteLength - offset;
      return {
        acceptedBytes: Math.min(writes === 1 ? 17 : remaining, remaining),
        status: "accepted",
      };
    },
  };
  const writer = new SerializedWriter(sink, {
    maxTransactionBytes: 2_048,
    maxQueuedBytes: 4_096,
    maxQueuedTransactions: 4,
  });
  const bytes = Uint8Array.from({ length: WRITER_BYTES }, (_, index) => index % 251);
  const queueSnapshots: number[] = [];
  let queuePeak = 0;
  const sampleQueue = (): void => {
    const snapshot = writer.snapshot;
    queueSnapshots.push(snapshot.queuedTransactions);
    queuePeak = Math.max(queuePeak, snapshot.queuedTransactions);
  };
  sampleQueue();
  const first = writer.submit({ transactionId: "partial-1", bytes });
  sampleQueue();
  const second = writer.submit({ transactionId: "partial-2", bytes: bytes.slice(0, 128) });
  sampleQueue();
  const receipts = await Promise.all([first, second]);
  sampleQueue();
  const snapshot = await writer.flush();
  sampleQueue();
  await writer.close();
  sampleQueue();
  if (receipts.some((receipt) => receipt.outcome !== "completed")) {
    throw new Error("partial writer did not complete both transactions");
  }
  return {
    correctness: {
      acceptedOffsets: receipts.map((receipt) => receipt.acceptedByteOffset),
      calls,
      finalState: snapshot.state,
      outcomes: receipts.map((receipt) => receipt.outcome),
      queueSnapshots,
    },
    metrics: {
      acceptedBytes: bytes.byteLength + 128,
      bytes: bytes.byteLength + 128,
      operations: 2,
      queuePeak,
      writerCalls: writes,
    },
    variant: "serialized-writer-short-write-queue",
  };
}
