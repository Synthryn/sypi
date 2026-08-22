import {
  InputParser,
  SerializedWriter,
  type InputParserFeedResult,
  type WriterSink,
} from "@sytui/host-node";
import { Text } from "@sytui/jsx";

import { ComponentTestRenderer } from "./component-renderer.ts";
import { type NamedPerformanceExecution, type PerformanceClock } from "./performance-budgets.ts";

const PARSER_FLOOD_BYTES = 16_384;
const PARSER_FEED_BYTES = 1_024;
const WRITER_BYTES = 1_024;
const IDLE_INTERVAL_MICROS = 10_000;
const IDLE_TICKS_PER_INTERVAL = 8;

export async function runIdle(nowMicros: PerformanceClock): Promise<NamedPerformanceExecution> {
  const renderer = new ComponentTestRenderer(Text({ text: "idle probe" }), {
    viewport: { columns: 20, rows: 4 },
  });
  const started = nowMicros();
  let idleTicks = 0;
  let idleFrames = 0;
  let failure: Error | null = null;
  while (failure === null && idleTicks < IDLE_TICKS_PER_INTERVAL) {
    const beforeRevision = renderer.snapshot.revision;
    const settled = await renderer.idle();
    if (!settled.ok) {
      failure = new Error(`idle renderer returned ${settled.error.code}`);
      break;
    }
    const afterRevision = renderer.snapshot.revision;
    const renderedFrames = afterRevision - beforeRevision;
    if (renderedFrames < 0n || renderedFrames > BigInt(Number.MAX_SAFE_INTEGER)) {
      failure = new Error("idle renderer returned an invalid frame count");
      break;
    }
    idleFrames += Number(renderedFrames);
    idleTicks += 1;
  }
  const disposed = renderer.dispose();
  if (!disposed.ok) {
    throw new Error(`idle renderer dispose returned ${disposed.error.code}`);
  }
  if (failure !== null) throw failure;
  const intervalMicros = nowMicros() - started;
  if (intervalMicros < 0 || intervalMicros > IDLE_INTERVAL_MICROS) {
    throw new Error("idle renderer exceeded its bounded measurement interval");
  }
  return {
    correctness: {
      idleFrames,
      invalidation: false,
    },
    metrics: { bytes: 0, idleFrames, operations: idleTicks },
    variant: "component-renderer-idle-window",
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
